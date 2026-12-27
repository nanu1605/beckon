//! Which microphone and which loudspeaker to use, out of those that are there (spec 8.1).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Microphone,
    Speaker,
}

/// How a device is connected, as far as it matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link {
    /// Built in, or by a cable.
    Wire,
    /// Bluetooth with good sound, in one direction.
    Bluetooth,
    /// Bluetooth as for a phone call: with a microphone, and with poor sound.
    HandsFree,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    /// Stays the same when Windows starts again and when the device is plugged in again, but not when its driver is
    /// installed anew.
    pub id: String,
    /// As Windows shows it, such as "Headset (WH-1000XM4)". Two devices can have the same one.
    pub name: String,
    /// Whether Windows uses it when nothing else is asked for.
    pub standard: bool,
    /// A real microphone on its own, and no line input, no headset and no copy of what the PC plays.
    pub microphone: bool,
    pub link: Link,
    /// The same for all parts of one thing, such as the microphone and the loudspeakers of a headset. 0 if unknown.
    pub container: u128,
}

/// What the user has picked in the settings. The name helps when the device got a new id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pick {
    pub id: String,
    pub name: String,
}

/// The name without the number that Windows puts into it when the device sits in another socket: "Microphone (2- USB Audio)".
fn plain(name: &str) -> String {
    match name.split_once('(') {
        Some((before, rest)) => {
            let without = rest.trim_start_matches(|c: char| c.is_ascii_digit());
            format!("{before}({}", without.strip_prefix("- ").filter(|_| without.len() < rest.len()).unwrap_or(rest))
        }
        None => name.to_owned(),
    }
}

/// The device to use: the picked one if it is there, and otherwise the standard one of Windows.
///
/// `spare` is for the microphone: with it, a standard microphone that sits in a Bluetooth headset is left alone if there is
/// another one with a wire. Such a headset needs seconds until it listens, and music in it would sound like a phone call.
pub fn choose<'a>(devices: &'a [Device], pick: Option<&Pick>, spare: bool) -> Option<&'a Device> {
    if let Some(pick) = pick
        && let Some(picked) = devices
            .iter()
            .find(|d| d.id == pick.id)
            .or_else(|| devices.iter().find(|d| plain(&d.name) == plain(&pick.name)))
    {
        return Some(picked);
    }
    let standard = devices.iter().find(|d| d.standard);
    if spare && standard.is_some_and(|d| d.link != Link::Wire) {
        return devices.iter().find(|d| d.link == Link::Wire && d.microphone).or(standard);
    }
    standard
}

/// The loudspeaker for a microphone that is in use. Windows 10 shows a Bluetooth headset as two loudspeakers. While its
/// microphone is open, it throws away what the one with good sound gets, so the other one has to be used.
pub fn beside<'a>(speakers: &'a [Device], chosen: &'a Device, microphone: &Device) -> &'a Device {
    let its = |s: &&Device| s.container == microphone.container && s.link == Link::HandsFree;
    let same = microphone.container != 0 && microphone.container == chosen.container;
    let needed = same && microphone.link == Link::HandsFree;
    speakers.iter().find(its).filter(|_| needed).unwrap_or(chosen)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(id: &str, name: &str, standard: bool, link: Link, container: u128) -> Device {
        Device { id: id.into(), name: name.into(), standard, microphone: name != "Stereo Mix", link, container }
    }

    #[test]
    fn takes_the_picked_one_then_its_name_then_the_standard_one() {
        let all = [device("a", "Built in", true, Link::Wire, 1), device("b", "USB", false, Link::Wire, 2)];
        let id = |pick: Option<Pick>| choose(&all, pick.as_ref(), false).map(|d| d.id.as_str());
        assert_eq!(id(None), Some("a"));
        assert_eq!(id(Some(Pick { id: "b".into(), name: "USB".into() })), Some("b"));
        assert_eq!(id(Some(Pick { id: "old".into(), name: "USB".into() })), Some("b"));
        assert_eq!(id(Some(Pick { id: "old".into(), name: "Gone".into() })), Some("a"));
        // In another socket, Windows gives it another id and counts it.
        let moved = [device("a", "Built in", true, Link::Wire, 1), device("c", "Mic (2- USB)", false, Link::Wire, 2)];
        let pick = Pick { id: "b".into(), name: "Mic (USB)".into() };
        assert_eq!(choose(&moved, Some(&pick), false).map(|d| d.id.as_str()), Some("c"));
        assert_eq!((plain("Mic (4K webcam)"), plain("Mic (13- X)")), ("Mic (4K webcam)".into(), "Mic (X)".into()));
        assert_eq!(choose(&[], None, false), None);
    }

    #[test]
    fn spares_a_headset_only_if_there_is_another_microphone_and_none_was_picked() {
        let headset = device("h", "Headset", true, Link::HandsFree, 5);
        let built_in = device("b", "Built in", false, Link::Wire, 1);
        let both = [headset.clone(), built_in.clone()];
        assert_eq!(choose(&both, None, true), Some(&built_in));
        assert_eq!(choose(&both, None, false), Some(&headset));
        assert_eq!(choose(&both[..1], None, true), Some(&headset));
        let mix = device("m", "Stereo Mix", false, Link::Wire, 1);
        assert_eq!(
            choose(&[headset.clone(), mix], None, true),
            Some(&headset),
            "that would hear the PC and not the user"
        );
        let pick = Pick { id: "h".into(), name: "Headset".into() };
        assert_eq!(choose(&both, Some(&pick), true), Some(&headset));
    }

    #[test]
    fn uses_the_loudspeaker_that_works_beside_the_microphone() {
        let stereo = device("s", "Stereo", true, Link::Bluetooth, 5);
        let call = device("c", "Hands-Free", false, Link::HandsFree, 5);
        let desk = device("d", "Desk", false, Link::Wire, 1);
        let microphone = device("m", "Hands-Free", true, Link::HandsFree, 5);
        let windows_10 = [stereo.clone(), call.clone(), desk.clone()];
        assert_eq!(beside(&windows_10, &stereo, &microphone), &call);
        assert_eq!(beside(&windows_10, &stereo, &device("b", "Built in", false, Link::Wire, 1)), &stereo);
        assert_eq!(beside(&windows_10, &desk, &microphone), &desk);
        // Windows 11 has only one.
        assert_eq!(beside(&windows_10[..1], &stereo, &microphone), &stereo);
    }
}
