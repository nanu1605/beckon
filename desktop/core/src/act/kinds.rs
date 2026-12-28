//! What kind of file a name stands for: what it is for the user ("the PDF", "the photo"), and whether opening it runs something.
//!
//! The lists of what runs were joined from three that others keep: what Outlook on the web blocks (Microsoft, July 2025), the
//! endings that Windows keeps for itself (Microsoft, February 2025), and what Chromium warns about on Windows (version 70 of its
//! list). The last one is our own.

use beckon_protocol::actions::FilesFindParametersKind as Wanted;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Opens {
    /// Opening it shows it. No question.
    Shows,
    /// Opening it runs, installs or mounts something, or changes settings. The user holds the button, every time.
    Runs,
    /// A document that can bring its own program with it. Office asks before it runs that.
    Macros,
    /// It only points somewhere. What it points to decides.
    Points,
}

/// In all lists or in some of them. Left out of them on purpose, because they only show something: cfg, eml, ini, msg, ttf, xml,
/// xsd, xsl and the drawings of Visio without macros.
const RUNS: &str = "accda accdb accde accdr accountpicture-ms ad ade adp apk app appcontent-ms application appref-ms appx \
    appxbundle asp aspx asx bas bat bgi cab cdxml cer chi chm class cmd cnt com cpf cpi cpl crd crds crt crx csh der diagcab \
    diagcfg diagpkg dll drv efi exe fon fxp gadget grp hlp hme hpj hta htc htt img inf ins inx iqy iso isp isu its jar jnlp \
    job js jse ksh local mad maf mag mam manifest maq mar mas mat mau mav maw mcf mda mdb mde mdt mdw mdz mht mhtml mmc mof \
    msc msh msh1 msh1xml msh2 msh2xml mshxml msi msix msixbundle msp mst msu ocx ops osd oxt paf partial pcd pif pl plg plsc \
    prf prg printerexport provxml ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psdm1 psm1 pssc pst pvw py pyc pyd pyo pyw pyz pyzw rb \
    rbw rdp reg rels rgs rgu scf scr sct settingcontent-ms shb shs slk spl swf sys theme tmp tsk u3p udl vb vbe vbp vbs \
    vbscript vhd vhdx vsmacros vsw webpnp ws wsb wsc wsf wsh xaml xbap xdp xip xll xnk xrm-ms";

/// In none of the lists. Installers and add-ins, scripts of languages that people install, themes, and data links of Excel.
const RUNS_TOO: &str = "a3x ahk appinstaller au3 bash cjs contact deskthemepack dqy ipy jl lua mjs odc oqy \
    osdx php phar ppa ppam ppkg rqy sh tcl themepack vbox-extpack vsix vsto wll xla xlam xpi zsh";

/// Links and saved searches.
const POINTS: &str = "library-ms lnk search-ms searchconnector-ms url website";

const MACROS: &str = "docm dotm potm ppsm pptm sldm vsdm vssm vstm xlsb xlsm xltm";

/// Programs that run the file they are given. Whatever opens with one of them runs, whatever its ending is.
pub const RUNNERS: &str = "autohotkey autohotkey32 autohotkey64 autohotkeyu64 autoit3 bash bun cmd control cscript deno dfsvc \
    git-bash groovy hh java javaw julia lua mmc mshta msiexec node perl php powershell pwsh py pythonw python pyw regedit \
    regsvr32 rscript ruby rubyw rundll32 sh tclsh wish wperl wscript wsl wusa";

fn lists(list: &str, word: &str) -> bool {
    list.split_ascii_whitespace().any(|other| other.eq_ignore_ascii_case(word))
}

/// What the name alone says. Windows is asked as well.
pub fn opens(name: &str) -> Opens {
    let Some((_, ending)) = name.rsplit_once('.') else {
        // Without an ending, Windows would try .exe, .bat and others. The caller must not open it by its path.
        return Opens::Shows;
    };
    if ending.starts_with('{') || lists(RUNS, ending) || lists(RUNS_TOO, ending) {
        // "x.{3050F4D8-…}" is a web program in disguise, also as a folder.
        Opens::Runs
    } else if lists(POINTS, ending) {
        Opens::Points
    } else if lists(MACROS, ending) {
        Opens::Macros
    } else {
        Opens::Shows
    }
}

/// Whether a program, given by its path or its name, runs what it opens.
pub fn runner(program: &str) -> bool {
    let name = program.rsplit(['\\', '/']).next().unwrap_or(program);
    let plain = name.trim_matches('"');
    let plain = plain.get(..plain.len().saturating_sub(4)).filter(|_| plain.to_ascii_lowercase().ends_with(".exe"));
    // "python3.13.exe"
    let plain = plain.unwrap_or(name).trim_end_matches(|letter: char| letter.is_ascii_digit() || letter == '.');
    lists(RUNNERS, plain) || lists(RUNNERS, name.trim_end_matches(".exe"))
}

/// Where a file ending in .url leads.
pub fn address(shortcut: &str) -> Option<&str> {
    let mut inside = false;
    for line in shortcut.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line.eq_ignore_ascii_case("[InternetShortcut]");
        } else if let Some((key, value)) = line.split_once('=')
            && inside
            && key.trim().eq_ignore_ascii_case("url")
        {
            return Some(value.trim());
        }
    }
    None
}

/// The zone in the mark that a browser leaves on a file: 3 is the internet, 4 is a place that is not trusted.
pub fn zone(mark: &str) -> Option<u32> {
    mark.lines().find_map(|line| line.trim().strip_prefix("ZoneId=")?.trim().parse().ok())
}

/// What users call a document, a photo and so on.
const DOCUMENTS: &str = "doc docm docx dot dotx epub md odt pages pdf rtf tex txt wpd xps";
const SPREADSHEETS: &str = "csv numbers ods tsv xls xlsb xlsm xlsx xlt xltx";
const SLIDES: &str = "key odp pps ppsx ppt pptm pptx";
const IMAGES: &str =
    "ai arw avif bmp cr2 cr3 dng eps gif heic heif ico jfif jpeg jpg nef png psd raw svg tif tiff webp";
const VIDEOS: &str = "3gp avi flv m2ts m4v mkv mov mp4 mpeg mpg mts ogv ts webm wmv";
const SOUNDS: &str = "aac aif aiff amr flac m4a m4b mid midi mp3 ogg opus wav wma";

/// Others that people name, and that open nothing but themselves.
const OTHERS: [&str; 34] = [
    "7z", "apk", "bak", "bib", "c", "cfg", "conf", "cpp", "css", "dwg", "dxf", "eml", "gz", "htm", "html", "ics",
    "ini", "iso", "json", "log", "obj", "otf", "rar", "sql", "srt", "stl", "tar", "toml", "ttf", "vcf", "xml", "yaml",
    "yml", "zip",
];
const PROGRAMS: [&str; 4] = ["exe", "msi", "lnk", "bat"];

/// The same ending, if it is one that people use. "2.0" and "Dr.Rao" have none.
pub fn known_ending(ending: &str) -> Option<&'static &'static str> {
    static ALL: std::sync::LazyLock<Vec<&'static str>> = std::sync::LazyLock::new(|| {
        let lists = [DOCUMENTS, SPREADSHEETS, SLIDES, IMAGES, VIDEOS, SOUNDS];
        lists.iter().flat_map(|list| list.split(' ')).chain(OTHERS).chain(PROGRAMS).collect()
    });
    ALL.iter().find(|known| known.eq_ignore_ascii_case(ending))
}

pub fn is_ending(ending: &str) -> bool {
    known_ending(ending).is_some()
}

/// The ending in small letters and without its dot. Empty if there is none.
pub fn ending(name: &str) -> String {
    name.rsplit_once('.')
        .filter(|(stem, _)| !stem.is_empty())
        .map(|(_, ending)| ending.to_ascii_lowercase())
        .unwrap_or_default()
}

/// Whether a file is what the user looks for. Slides are documents, and so are PDFs.
pub fn is_a(name: &str, folder: bool, wanted: Wanted) -> bool {
    if folder || wanted == Wanted::Folder {
        return folder && matches!(wanted, Wanted::Folder | Wanted::Any);
    }
    let ending = ending(name);
    let one_of = |all: &str| lists(all, &ending);
    match wanted {
        Wanted::Document => one_of(DOCUMENTS) || one_of(SLIDES),
        Wanted::Spreadsheet => one_of(SPREADSHEETS),
        Wanted::Pdf => ending == "pdf",
        Wanted::Image => one_of(IMAGES),
        Wanted::Video => one_of(VIDEOS),
        Wanted::Audio => one_of(SOUNDS),
        Wanted::Any => true,
        Wanted::Folder => false,
    }
}

/// How a few files are called together: "3 PDF files", "1 photo".
pub fn called(wanted: Wanted, count: usize) -> &'static str {
    let one = count == 1;
    match wanted {
        Wanted::Document => {
            if one {
                "document"
            } else {
                "documents"
            }
        }
        Wanted::Spreadsheet => {
            if one {
                "spreadsheet"
            } else {
                "spreadsheets"
            }
        }
        Wanted::Pdf => {
            if one {
                "PDF"
            } else {
                "PDFs"
            }
        }
        Wanted::Image => {
            if one {
                "picture"
            } else {
                "pictures"
            }
        }
        Wanted::Video => {
            if one {
                "video"
            } else {
                "videos"
            }
        }
        Wanted::Audio => {
            if one {
                "audio file"
            } else {
                "audio files"
            }
        }
        Wanted::Folder => {
            if one {
                "folder"
            } else {
                "folders"
            }
        }
        Wanted::Any => {
            if one {
                "file"
            } else {
                "files"
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_what_runs() {
        for name in [
            "setup.EXE",
            "a.pdf.scr",
            "x.ps1",
            "y.py",
            "z.iso",
            "a.appinstaller",
            "b.settingcontent-ms",
            "c.ahk",
            "d.jar",
            "x.{3050F4D8-98B5-11CF-BB82-00AA00BDCE0B}",
            "e.reg",
            "f.xll",
        ] {
            assert_eq!(opens(name), Opens::Runs, "{name}");
        }
        for name in ["a.pdf", "b.docx", "c.xls", "photo.jpg", "notes", "site.html", "mail.eml", "a.exe.txt", "x.zip"] {
            assert_eq!(opens(name), Opens::Shows, "{name}");
        }
        assert_eq!((opens("a.lnk"), opens("b.xlsm")), (Opens::Points, Opens::Macros));
        assert!(runner(r"C:\Python\python3.13.exe") && runner("WScript.exe") && runner(r#""C:\x\node.exe""#));
        assert!(!runner(r"C:\Program Files\Microsoft Office\EXCEL.EXE") && !runner("Code.exe"));
    }

    #[test]
    fn reads_shortcuts_and_marks() {
        assert_eq!(address("[InternetShortcut]\r\nURL=https://example.com/\r\n"), Some("https://example.com/"));
        assert_eq!(address("[Other]\nURL=file:///x\n"), None);
        assert_eq!(zone("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=about:internet"), Some(3));
        assert_eq!(zone(""), None);
    }

    #[test]
    fn no_ending_stands_in_two_lists() {
        let all: Vec<&str> =
            [RUNS, RUNS_TOO, POINTS, MACROS].iter().flat_map(|list| list.split_ascii_whitespace()).collect();
        let mut once = all.clone();
        once.sort_unstable();
        once.dedup();
        assert_eq!(once.len(), all.len());
    }

    #[test]
    fn a_name_says_what_it_is_for_the_user() {
        for (name, wanted, yes) in [
            ("Invoice.PDF", Wanted::Pdf, true),
            ("Invoice.PDF", Wanted::Document, true),
            ("Pitch.pptx", Wanted::Document, true),
            ("Budget.xlsx", Wanted::Spreadsheet, true),
            ("Budget.xlsx", Wanted::Document, false),
            ("IMG_1830.HEIC", Wanted::Image, true),
            ("song.mp3", Wanted::Audio, true),
            ("film.mkv", Wanted::Video, true),
            (".gitignore", Wanted::Document, false),
            ("notes", Wanted::Any, true),
        ] {
            assert_eq!(is_a(name, false, wanted), yes, "{name}");
        }
        assert!(is_a("Photos.pdf", true, Wanted::Folder) && is_a("Photos", true, Wanted::Any));
        assert!(!is_a("Photos.pdf", true, Wanted::Pdf) && !is_a("a.txt", false, Wanted::Folder));
        assert_eq!((called(Wanted::Pdf, 1), called(Wanted::Pdf, 3)), ("PDF", "PDFs"));
    }
}
