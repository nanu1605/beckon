//! What the user has set for the actions on this PC: what they always allow, and where the assistant may work (spec 10.4, 10.5, 13.6).

use serde::Serialize;

use super::{
    MAIL,
    approval::Kind,
    hands::{ALWAYS, FOLDERS, always_allowed, folders, set_folders},
    history, remind,
    scope::Known,
};
use crate::{secret::hash, settings::Settings};

/// Whose settings these are. Only a hash of it is kept.
pub const WHOSE: &str = "whose";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Allowed {
    pub kind: Kind,
    /// "Moving and renaming files"
    pub covers: &'static str,
}

/// One of the folders that Windows gives to everybody.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Usual {
    pub which: Known,
    pub name: &'static str,
    pub on: bool,
}

/// For the page with the settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Rules {
    pub always: Vec<Allowed>,
    pub usual: Vec<Usual>,
    /// The paths of the folders that the user has added. They are shown, and never leave this PC.
    pub added: Vec<String>,
}

impl Rules {
    pub fn open(settings: &Settings) -> Self {
        let folders = folders(settings);
        let allowed = always_allowed(settings);
        let always = Kind::ALL.into_iter().filter(|kind| allowed.contains(kind));
        Self {
            always: always.map(|kind| Allowed { kind, covers: kind.covers() }).collect(),
            usual: Known::ALL
                .map(|which| Usual { which, name: which.name(), on: !folders.removed.contains(&which) })
                .into(),
            added: folders.added,
        }
    }
}

/// Lets the assistant work in one of the usual folders, or not any more.
pub fn switch(settings: &Settings, which: Known, on: bool) {
    let mut folders = folders(settings);
    folders.removed.retain(|known| *known != which);
    if !on {
        folders.removed.push(which);
    }
    set_folders(settings, &folders);
}

/// `path` has been checked before (`Pc::may_allow`).
pub fn add(settings: &Settings, path: &str) {
    let mut folders = folders(settings);
    if !folders.added.iter().any(|known| super::paths::same(known, path)) {
        folders.added.push(path.to_owned());
        set_folders(settings, &folders);
    }
}

pub fn remove(settings: &Settings, path: &str) {
    let mut folders = folders(settings);
    folders.added.retain(|known| known != path);
    set_folders(settings, &folders);
}

/// Somebody has signed in. What another person has allowed, done and planned on this PC does not count for them, and they don't see
/// it either. It is put away, and whoever comes back finds everything as it was. Returns whether somebody else was here before.
pub fn belongs_to(settings: &Settings, email: &str) -> bool {
    let who = hash(&email.trim().to_lowercase());
    let before = settings.get(WHOSE);
    if before.as_ref() == Some(&who) {
        return false;
    }
    for key in [ALWAYS, FOLDERS, MAIL] {
        let put_away = |who: &str| format!("{key} of {who}");
        if let (Some(before), Some(value)) = (&before, settings.get(key)) {
            settings.set(&put_away(before), &value);
        }
        settings.remove(key);
        if let Some(value) = settings.get(&put_away(&who)) {
            settings.set(key, &value);
        }
        settings.remove(&put_away(&who));
    }
    // The server sends these anew. What can be undone knows by itself whose it is (`UndoLog`).
    for key in [history::KEY, remind::KEY] {
        settings.remove(key);
    }
    settings.set(WHOSE, &who);
    before.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::act::{hands::always_allow, scope::Folders};

    #[test]
    fn the_page_shows_what_counts_and_everything_can_be_taken_back() {
        let settings = Settings::in_memory();
        let rules = Rules::open(&settings);
        assert!(rules.always.is_empty() && rules.added.is_empty());
        assert_eq!((rules.usual.len(), rules.usual.iter().all(|one| one.on)), (6, true));

        always_allow(&settings, Kind::Recycle, true);
        switch(&settings, Known::Music, false);
        switch(&settings, Known::Music, false);
        add(&settings, r"D:\Work");
        add(&settings, r"d:\work");
        let rules = Rules::open(&settings);
        assert_eq!(
            serde_json::to_value(&rules).unwrap()["always"],
            serde_json::json!([{ "kind": "recycle", "covers": "Sending files to the Recycle Bin" }])
        );
        assert_eq!(rules.added, [r"D:\Work"]);
        assert_eq!(rules.usual.iter().filter(|one| !one.on).map(|one| one.name).collect::<Vec<_>>(), ["Music"]);

        always_allow(&settings, Kind::Recycle, false);
        switch(&settings, Known::Music, true);
        remove(&settings, r"D:\Work");
        assert_eq!(folders(&settings), Folders::default());
        assert!(Rules::open(&settings).always.is_empty());
    }

    #[test]
    fn nobody_finds_what_somebody_else_has_allowed() {
        let settings = Settings::in_memory();
        assert!(!belongs_to(&settings, "asha@example.com"));
        always_allow(&settings, Kind::Move, true);
        add(&settings, r"D:\Work");
        assert!(!belongs_to(&settings, " Asha@Example.com"), "the same person comes back");
        assert_eq!(always_allowed(&settings), [Kind::Move]);
        assert!(belongs_to(&settings, "rahul@example.com"));
        assert!(always_allowed(&settings).is_empty() && folders(&settings) == Folders::default());
        assert!(!settings.get(WHOSE).unwrap().contains("rahul"));
        add(&settings, r"D:\Films");
        assert!(belongs_to(&settings, "asha@example.com"));
        assert_eq!(
            (always_allowed(&settings), folders(&settings).added),
            (vec![Kind::Move], vec![r"D:\Work".to_owned()])
        );
        belongs_to(&settings, "rahul@example.com");
        assert_eq!((always_allowed(&settings), folders(&settings).added), (vec![], vec![r"D:\Films".to_owned()]));
    }
}
