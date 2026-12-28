//! In which folders the assistant may work (spec 10.5).
//!
//! The rules stand here and need no Windows. `desktop/pc` finds out where a path really leads, asks here, and holds the file until
//! the action is over, so that nobody can put a link in its place between the look and the action.

use beckon_protocol::protocol::{ActionResult, ResultCode};
use serde::{Deserialize, Serialize};

use super::{
    paths::{self, holds, same},
    results::{listed, not, short},
};

/// The folders of Windows that are allowed from the start.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Known {
    Desktop,
    Documents,
    Downloads,
    Pictures,
    Music,
    Videos,
}

impl Known {
    pub const ALL: [Self; 6] =
        [Self::Desktop, Self::Documents, Self::Downloads, Self::Pictures, Self::Music, Self::Videos];

    /// For the user and the model. In Windows it may have another name, in the language of the user.
    pub fn name(self) -> &'static str {
        match self {
            Self::Desktop => "Desktop",
            Self::Documents => "Documents",
            Self::Downloads => "Downloads",
            Self::Pictures => "Pictures",
            Self::Music => "Music",
            Self::Videos => "Videos",
        }
    }

    /// The folder that somebody means: "downloads", "the desktop", "my photos".
    pub fn meant(said: &str) -> Option<Self> {
        let said = said.trim().trim_matches(['\\', '/']).to_lowercase();
        let said = ["the ", "my "].iter().find_map(|word| said.strip_prefix(word)).unwrap_or(&said);
        let said = said.strip_suffix(" folder").unwrap_or(said);
        Some(match said {
            "desktop" | "desk top" => Self::Desktop,
            "documents" | "document" | "docs" | "my documents" => Self::Documents,
            "downloads" | "download" => Self::Downloads,
            "pictures" | "picture" | "photos" | "images" => Self::Pictures,
            "music" | "songs" => Self::Music,
            "videos" | "video" | "movies" => Self::Videos,
            _ => return None,
        })
    }
}

/// What the user has changed in the settings: folders of their own, and those from the start that they do not want.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Folders {
    pub added: Vec<String>,
    pub removed: Vec<Known>,
}

/// Why something may not be used, or can't be.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    /// The text is no path that is taken.
    Path(paths::Refused),
    /// Not in an allowed folder, or in a place that is never allowed.
    Outside,
    /// It, or a folder above it, is hidden or belongs to the system.
    Hidden,
    /// It only stands for something elsewhere.
    Link,
    /// One of the allowed folders itself, one of Windows' own, or a folder with such a one in it.
    Kept,
    Gone,
    /// Programs have it open, by name if they are known.
    InUse(Vec<String>),
    NoRight,
    /// Windows' protection against ransomware keeps unknown apps out of this folder.
    Guarded,
    /// Windows has not answered.
    Silent,
    Other,
}

impl Refused {
    /// The result of an action that cannot go on with `name`.
    pub fn result(&self, name: &str) -> ActionResult {
        use ResultCode::{Failed, NeedsAdmin, NotFound, NotSupported, OutOfScope, Timeout};
        let name = short(name);
        match self {
            Self::Path(paths::Refused::TooLong) => {
                not(NotSupported, format!("The path of {name} is too long for Windows."))
            }
            Self::Path(_) => not(Failed, format!("Windows does not take \"{name}\" as a name or a path.")),
            Self::Outside => not(
                OutOfScope,
                format!(
                    "{name} is not in a folder that the user has allowed. They can add folders in the settings, under Folders."
                ),
            ),
            Self::Hidden => {
                not(OutOfScope, format!("{name} is hidden or belongs to the system, so it may not be used."))
            }
            Self::Link => not(NotSupported, format!("{name} only points to another place, so it was left alone.")),
            Self::Kept => not(
                OutOfScope,
                format!("Windows needs the folder {name} where it is, so it may not be moved or deleted."),
            ),
            Self::Gone => not(NotFound, format!("{name} is not there any more.")),
            Self::InUse(by) if by.is_empty() => {
                not(Failed, format!("{name} is open in another program. It has to be closed first."))
            }
            Self::InUse(by) => not(Failed, format!("{name} is open in {}. It has to be closed first.", listed(by))),
            Self::NoRight => not(NeedsAdmin, format!("Windows wants administrator rights for {name}.")),
            Self::Guarded => not(
                Failed,
                "Windows protects this folder from apps that it does not know (Controlled folder access), so nothing was changed.",
            ),
            Self::Silent => {
                not(Timeout, format!("Windows has not answered in time, so it is not known what became of {name}."))
            }
            Self::Other => not(Failed, format!("Windows could not do that with {name}.")),
        }
    }
}

/// A folder, as the user sees it (`D:\Work`) and where it really is (`\Device\HarddiskVolume5\Work`). The second one is the same
/// whichever drive letter or link leads there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub path: String,
    pub real: String,
}

/// All folders that matter, looked up anew for each request, because the user and OneDrive can move them.
#[derive(Clone, Debug, Default)]
pub struct Scope {
    pub allowed: Vec<Place>,
    /// Where nothing is ever allowed, whatever the user adds: Windows, the programs, AppData, and folders whose scripts run by
    /// themselves.
    pub never: Vec<Place>,
    /// What nobody may move or delete as a whole.
    pub kept: Vec<Place>,
    /// The folder of all profiles, and the two in it that are not somebody else's.
    pub profiles: Option<Place>,
    pub own: Vec<Place>,
}

impl Scope {
    /// The first look, at the text alone. It keeps a path to a strange server from ever being opened: already the question whether
    /// something exists there would give the user's sign-in away.
    pub fn starts_inside(&self, path: &str) -> Result<String, Refused> {
        let path = paths::clean(path).map_err(Refused::Path)?;
        if self.allowed.iter().any(|allowed| holds(&allowed.path, &path)) { Ok(path) } else { Err(Refused::Outside) }
    }

    /// The second look, at where it really is. Returns how many levels below its allowed folder that lies. Each of them must be
    /// neither hidden nor the system's.
    pub fn depth(&self, real: &str) -> Result<usize, Refused> {
        let levels = |path: &str| path.trim_end_matches('\\').matches('\\').count();
        let inside = self.allowed.iter().filter(|allowed| holds(&allowed.real, real));
        let depth = inside.map(|allowed| levels(real).saturating_sub(levels(&allowed.real))).min();
        depth.filter(|_| !self.barred(real)).ok_or(Refused::Outside)
    }

    pub fn barred(&self, real: &str) -> bool {
        let somebody_elses = self.profiles.as_ref().is_some_and(|all| {
            holds(&all.real, real) && !same(&all.real, real) && !self.own.iter().any(|own| holds(&own.real, real))
        });
        somebody_elses || self.never.iter().any(|never| holds(&never.real, real))
    }

    /// Whether it can go somewhere else as a whole.
    pub fn may_move(&self, real: &str) -> bool {
        !self.allowed.iter().chain(&self.kept).chain(&self.never).any(|kept| holds(real, &kept.real))
    }

    /// Whether the user may add it to the allowed folders. `system_drive` is the top of the drive that Windows is on.
    pub fn may_add(&self, real: &str, system_drive: &str) -> bool {
        !self.barred(real) && !same(real.trim_end_matches('\\'), system_drive.trim_end_matches('\\'))
    }
}

/// A folder as the user calls it: "Downloads", or "Documents\Invoices". The whole path would show their name, and it never leaves
/// the PC.
pub fn label(folder: &str, known: &[(String, String)]) -> String {
    let inside = known.iter().filter(|(path, _)| holds(path, folder)).max_by_key(|(path, _)| path.len());
    let Some((path, name)) = inside else {
        return paths::split(folder).map_or(folder, |(_, name)| name).to_owned();
    };
    let rest: Vec<&str> = folder
        .split('\\')
        .skip(path.trim_end_matches('\\').split('\\').count())
        .filter(|part| !part.is_empty())
        .collect();
    if rest.is_empty() { name.clone() } else { format!(r"{name}\{}", rest.join(r"\")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(path: &str) -> Place {
        Place { path: path.to_owned(), real: path.replacen("C:", r"\Device\V1", 1).replacen("D:", r"\Device\V2", 1) }
    }

    fn scope() -> Scope {
        Scope {
            allowed: vec![
                place(r"C:\Users\asha\Documents"),
                place(r"C:\Users\asha\Downloads"),
                place(r"D:\"),
                place(r"C:\Users\asha\Code"),
            ],
            never: [
                r"C:\Windows",
                r"C:\Program Files",
                r"C:\Users\asha\AppData",
                r"C:\Users\asha\Documents\PowerShell",
            ]
            .map(place)
            .to_vec(),
            kept: vec![place(r"C:\Users\asha"), place(r"C:\Users\asha\Documents"), place(r"C:\Users\asha\Pictures")],
            profiles: Some(place(r"C:\Users")),
            own: vec![place(r"C:\Users\asha"), place(r"C:\Users\Public")],
        }
    }

    #[test]
    fn the_text_alone_keeps_most_things_out() {
        let scope = scope();
        assert_eq!(
            scope.starts_inside("c:/users/asha/documents/a.txt").as_deref(),
            Ok(r"C:\users\asha\documents\a.txt")
        );
        for outside in [
            r"C:\Users\asha\Documents2\a.txt",
            r"C:\Windows\win.ini",
            r"\\stranger\share\a.txt",
            r"E:\a.txt",
            r"C:\Users\asha",
        ] {
            assert_eq!(scope.starts_inside(outside), Err(Refused::Outside), "{outside}");
        }
        assert_eq!(
            scope.starts_inside(r"C:\Users\asha\Documents\..\..\bob\a.txt"),
            Err(Refused::Path(paths::Refused::NotWhole))
        );
        assert_eq!(
            scope.starts_inside(r"\\?\C:\Users\asha\Documents\a.txt"),
            Err(Refused::Path(paths::Refused::Device))
        );
    }

    #[test]
    fn where_it_really_is_decides() {
        let scope = scope();
        let depth = |path: &str| scope.depth(&place(path).real);
        assert_eq!(depth(r"C:\Users\asha\Documents\Invoices\a.pdf"), Ok(2));
        assert_eq!(depth(r"C:\Users\asha\Downloads"), Ok(0));
        assert_eq!(depth(r"D:\Films\a.mkv"), Ok(2));
        // A link in Documents that leads there.
        for outside in [
            r"C:\Windows\System32\a.dll",
            r"C:\Users\bob\Documents\a.txt",
            r"C:\Users\asha\AppData\Roaming\x",
            r"C:\Users\asha\Documents\PowerShell\profile.ps1",
        ] {
            assert_eq!(depth(outside), Err(Refused::Outside), "{outside}");
        }
    }

    #[test]
    fn some_folders_stay_where_they_are_and_some_can_never_be_added() {
        let scope = scope();
        let moves = |path: &str| scope.may_move(&place(path).real);
        assert!(moves(r"C:\Users\asha\Documents\Invoices") && moves(r"C:\Users\asha\Documents\a.txt"));
        for stays in [
            r"C:\Users\asha\Documents",
            r"C:\Users\asha",
            r"D:\",
            r"C:\Users\asha\Code",
            r"C:\Users\asha\Documents\PowerShell",
        ] {
            assert!(!moves(stays), "{stays}");
        }
        let adds = |path: &str| scope.may_add(&place(path).real, r"\Device\V1\");
        assert!(
            adds(r"D:\Work") && adds(r"C:\Users\asha\Code") && adds(r"C:\Projects") && adds(r"C:\Users\Public\Shared")
        );
        for never in [r"C:\", r"C:\Windows\Temp", r"C:\Users\bob", r"C:\Program Files\x", r"C:\Users\asha\AppData"] {
            assert!(!adds(never), "{never}");
        }
    }

    #[test]
    fn a_folder_has_the_name_that_people_know() {
        let known = [
            (r"C:\Users\asha\OneDrive\Dokumente".to_owned(), "Documents".to_owned()),
            (r"D:\Work".to_owned(), "Work".to_owned()),
        ];
        assert_eq!(label(r"c:\users\asha\onedrive\dokumente\Invoices\2026", &known), r"Documents\Invoices\2026");
        assert_eq!(label(r"D:\Work", &known), "Work");
        assert_eq!(label(r"E:\Somewhere\Else", &known), "Else");
        for (said, meant) in [
            ("downloads", Some(Known::Downloads)),
            ("The Desktop", Some(Known::Desktop)),
            ("my photos folder", Some(Known::Pictures)),
            ("Invoices", None),
        ] {
            assert_eq!(Known::meant(said), meant, "{said}");
        }
    }

    #[test]
    fn a_refusal_says_what_the_user_can_do() {
        let result = Refused::InUse(vec!["Excel".to_owned()]).result("Budget.xlsx");
        assert_eq!(result.summary, "Budget.xlsx is open in Excel. It has to be closed first.");
        assert_eq!(Refused::Outside.result("a.txt").code, ResultCode::OutOfScope);
        assert_eq!(Refused::NoRight.result("a.txt").code, ResultCode::NeedsAdmin);
        assert!(!Refused::Gone.result("a.txt").ok);
    }
}
