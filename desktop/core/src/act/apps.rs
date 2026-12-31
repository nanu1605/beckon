//! Opening, closing and switching apps (actions 1 to 4).

use beckon_protocol::{
    actions::{
        ActionTier, AppCloseParameters, AppMinimiseParameters, AppMinimiseParametersState as State, AppOpenParameters,
        AppSwitchParameters, AppSwitchParametersDirection as Direction, BeckonControlParameters,
        BeckonControlParametersOp,
    },
    identity::SHORT_NAME,
    protocol::{ActionResult, ResultCode},
};
use serde_json::Value;
use std::collections::HashMap;

use super::{
    hands::{Act, Hands, Outside},
    names::{Meant, Query, pick},
    pc::{App, Closed, Opening, Pc, Size, Window},
    results::{Or, With, count, done, ends_of, not, pieces, short, whole},
    web,
    windows::{app_of, is_of, plain_name},
};

/// Nobody has more windows than this, and nobody waits longer.
const MOST_WINDOWS: usize = 20;

/// The window that the user is looking at.
fn is_this(said: &str) -> bool {
    let said = said.trim().to_lowercase();
    [
        "this",
        "this window",
        "this app",
        "it",
        "current",
        "current window",
        "the window",
        "window",
        "active window",
        "yeh",
        "ye",
        "isko",
        "ise",
    ]
    .contains(&said.as_str())
}

fn names_of(app: &App) -> Vec<&str> {
    std::iter::once(&app.name).chain(&app.also).map(String::as_str).collect()
}

/// Names that sound the same are the same: "Snipping Tool" and "SnippingTool".
fn spoken(name: &str) -> String {
    name.split_whitespace().flat_map(str::chars).flat_map(char::to_lowercase).collect()
}

/// The apps, with every name once. On many PCs, Windows lists Notepad twice: as the app of today, and as the program that it has replaced.
/// Nobody can say which one of them is meant, so this decides, and nobody is asked. What is open comes first, the one used last before the
/// others. Then what starts without an administrator, what stands in the Start menu, and what comes as a package, because that is the newer
/// one of the two.
fn each_name_once(apps: &[App], windows: &[Window]) -> Vec<App> {
    let open: Vec<&App> = windows.iter().filter_map(|window| app_of(window, apps)).collect();
    let rank = |app: &App| {
        let used = open.iter().position(|one| std::ptr::eq(*one, app)).unwrap_or(usize::MAX);
        (used, app.as_admin, app.id.is_empty(), app.package.is_empty(), !app.arguments.is_empty())
    };
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut once: Vec<(&App, Vec<&String>)> = Vec::new();
    for app in apps {
        let at = *places.entry(spoken(&app.name)).or_insert(once.len());
        match once.get_mut(at) {
            None => once.push((app, app.also.iter().collect())),
            Some((best, also)) => {
                also.extend(&app.also);
                if rank(app) < rank(best) {
                    *best = app;
                }
            }
        }
    }
    let with_all_names = |(app, also): (&App, Vec<&String>)| {
        let mut app = app.clone();
        for name in also {
            if !app.also.contains(name) {
                app.also.push(name.clone());
            }
        }
        app
    };
    once.into_iter().map(with_all_names).collect()
}

/// Whether a program shows web pages, several of them in one window.
fn is_browser(program: &str) -> bool {
    const ALL: [&str; 9] = ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "iexplore", "arc", "chromium"];
    let name = program.rsplit(['\\', '/']).next().unwrap_or(program).to_lowercase();
    ALL.contains(&name.trim_end_matches(".exe"))
}

/// An open app, with its windows. The one used last comes first.
struct Running {
    name: String,
    also: Vec<String>,
    windows: Vec<Window>,
}

impl Running {
    fn names(&self) -> Vec<&str> {
        std::iter::once(&self.name).chain(&self.also).map(String::as_str).collect()
    }
}

impl<P: Pc, O: Outside> Hands<P, O> {
    /// The app that somebody means, or what to ask them.
    fn app_meant(&self, said: &str) -> Or<App> {
        let apps = each_name_once(&self.pc.apps(), &self.pc.windows());
        let query = Query::of_an_app(said);
        match pick(&query, &apps, names_of) {
            Meant::One(app) => Ok(app.clone()),
            Meant::Nothing => Err(not(
                ResultCode::NotFound,
                format!("There is no app called {} on this PC. If it is a website, open that instead.", short(said)),
            )),
            Meant::Unsure(several) => {
                let options: Vec<Value> = several.iter().map(|app| Value::from(app.name.clone())).collect();
                let question = if options.len() == 1 {
                    format!("There is no app called {}. {} sounds like it.", short(said), several[0].name)
                } else {
                    format!("{} could mean {} apps.", short(said), options.len())
                };
                Err(not(ResultCode::NeedsChoice, question).with("options", options))
            }
        }
    }

    pub(super) fn open_app(&mut self, wish: AppOpenParameters) -> Or<Act<P, O>> {
        if wish.name.trim().eq_ignore_ascii_case(SHORT_NAME) && wish.target.is_none() {
            let open = BeckonControlParameters {
                op: BeckonControlParametersOp::Open,
                page: None,
                character: None,
                state: None,
            };
            return Ok(Act::everyday("Open the app?", move |hands: &mut Self| hands.app.control(&open)));
        }
        let app = self.app_meant(&wish.name)?;
        let name = short(&app.name);
        let Some(target) = wish.target.as_deref().map(str::trim).filter(|target| !target.is_empty()) else {
            let new_window = wish.new_window.unwrap_or(false);
            return Ok(Act::everyday(format!("Open {name}?"), move |hands: &mut Self| hands.start(&app, new_window)));
        };
        if self.refs.path(target).is_none() && (target.contains("://") || target.starts_with("www.")) {
            let address = if target.contains("://") { target.to_owned() } else { format!("https://{target}") };
            let address = web::check(&address).map_err(web::Refusal::result)?;
            let site = web::site_of(&address);
            let shown = ends_of(address.as_str(), 160, 40);
            let details = if shown == address.as_str() { Vec::new() } else { pieces(address.as_str(), 300) };
            let act = Act::everyday(format!("Open {shown} in {name}?"), move |hands: &mut Self| {
                match hands.pc.start(&app, Some(address.as_str())) {
                    Ok(()) => done(format!("Opened {site} in {name}.")),
                    Err(result) => result,
                }
            });
            return Ok(Act { details, ..act });
        }
        let path = self.path_meant(Some(target), None)?;
        let item = self.item(&path)?;
        // Whatever the app is: a program or a script asks for the same approval here as when it is opened by itself (10.4).
        let runs = !item.folder && self.pc.opening(&item) != Opening::Shows;
        let file = super::paths::split(&item.path).map_or(item.path.as_str(), |(_, name)| name);
        let (file, details) = (short(file), whole(file));
        let question = if runs {
            format!("Open the program or shortcut {file} from {} with {name}?", self.place(&item.path))
        } else {
            format!("Open {file} with {name}?")
        };
        let act = Act::everyday(question, move |hands: &mut Self| {
            match hands.is_the_same(&item, runs).and_then(|()| hands.pc.start(&app, Some(&item.path))) {
                Ok(()) => {
                    let _ = hands.index.used(&item.path, hands.pc.now());
                    done(format!("Opened {file} with {name}."))
                }
                Err(result) => result,
            }
        });
        Ok(if runs {
            let note = Some("Only open it if you know where it comes from.");
            Act { tier: ActionTier::Dangerous, details, note, ..act }
        } else {
            Act { details, ..act }
        })
    }

    fn start(&mut self, app: &App, new_window: bool) -> ActionResult {
        let name = short(&app.name);
        if !new_window {
            let apps = self.pc.apps();
            if let Some(window) = self.pc.windows().into_iter().find(|window| is_of(window, app, &apps)) {
                return match self.pc.to_front(&window) {
                    Ok(()) => done(format!("{name} was open already, and is in front now.")),
                    Err(result) => result,
                };
            }
        }
        match self.pc.start(app, None) {
            Ok(()) => done(format!("Opened {name}.")),
            Err(result) => result,
        }
    }

    // -- Open windows ---------------------------------------------------------------------------

    /// All open apps, the one used last first.
    fn running(&self) -> Vec<Running> {
        let apps = self.pc.apps();
        let mut all: Vec<Running> = Vec::new();
        for window in self.pc.windows() {
            let app = app_of(&window, &apps);
            let name = app.map_or_else(|| plain_name(&window), |app| app.name.clone());
            match all.iter_mut().find(|one| spoken(&one.name) == spoken(&name)) {
                Some(one) => one.windows.push(window),
                None => all.push(Running {
                    name,
                    also: app.map(|app| app.also.clone()).unwrap_or_default(),
                    windows: vec![window],
                }),
            }
        }
        all
    }

    pub(super) fn name_of_window(&self, window: &Window) -> String {
        let apps = self.pc.apps();
        short(&app_of(window, &apps).map_or_else(|| plain_name(window), |app| app.name.clone()))
    }

    /// The windows that somebody means: those of an app, or the one with these words in its title.
    fn windows_meant(&self, said: &str) -> Or<(String, Vec<Window>)> {
        if is_this(said) {
            let window = self.pc.in_use().ok_or_else(|| not(ResultCode::NotFound, "No window is in use right now."))?;
            return Ok((self.name_of_window(&window), vec![window]));
        }
        let (query, running) = (Query::of_an_app(said), self.running());
        let found = match pick(&query, &running, Running::names) {
            Meant::One(one) => return Ok((short(&one.name), one.windows.clone())),
            Meant::Unsure(several) => several.into_iter().map(|one| one.name.clone()).collect::<Vec<_>>(),
            Meant::Nothing => Vec::new(),
        };
        // "Excel" is an app that is not open now, and not the page about Excel in the browser.
        let apps = self.pc.apps();
        if let Meant::One(app) = pick(&query, &each_name_once(&apps, &self.pc.windows()), names_of)
            && found.is_empty()
        {
            let windows: Vec<Window> = self.pc.windows().into_iter().filter(|one| is_of(one, app, &apps)).collect();
            let name = short(&app.name);
            let closed = || not(ResultCode::NotFound, format!("{name} is not open."));
            return if windows.is_empty() { Err(closed()) } else { Ok((name, windows)) };
        }
        let windows: Vec<(String, Window)> = running
            .iter()
            .flat_map(|one| one.windows.iter().map(|window| (one.name.clone(), window.clone())))
            .collect();
        if let Meant::One((name, window)) = pick(&query, &windows, |(_, window)| vec![&window.title]) {
            return Ok((short(name), vec![window.clone()]));
        }
        if found.is_empty() {
            return Err(not(ResultCode::NotFound, format!("{} is not open.", short(said))));
        }
        let options: Vec<Value> = found.iter().map(|name| Value::from(name.clone())).collect();
        Err(not(
            ResultCode::NeedsChoice,
            if options.len() == 1 {
                format!("{} is not open. {} is.", short(said), found[0])
            } else {
                format!("{} could mean {} open apps.", short(said), options.len())
            },
        )
        .with("options", options))
    }

    pub(super) fn close_app(&mut self, wish: &AppCloseParameters) -> Or<Act<P, O>> {
        let (name, windows) = self.windows_meant(&wish.name)?;
        let all = wish.all_windows.unwrap_or(false);
        // "Close YouTube" means a page. With it, everything else in the window of the browser would go.
        let said = Query::of_an_app(&wish.name);
        let is_page = !is_this(&wish.name)
            && windows.iter().any(|window| is_browser(&window.program))
            && self
                .running()
                .iter()
                .filter(|one| short(&one.name) == name)
                .all(|one| !matches!(pick(&said, std::slice::from_ref(one), Running::names), Meant::One(_)));
        if is_page {
            let what = short(wish.name.trim());
            let why = format!(
                "{what} is a page in {name}, and only the whole window can be closed, with all its pages. Nothing was closed. Ask whether to close {name}."
            );
            return Err(not(ResultCode::NeedsChoice, why).with("options", vec![Value::from(name)]));
        }
        Ok(Act::everyday(format!("Close {name}?"), move |hands: &mut Self| hands.close(&name, &windows, all)))
    }

    fn close(&mut self, name: &str, windows: &[Window], all: bool) -> ActionResult {
        let chosen = if all { &windows[..windows.len().min(MOST_WINDOWS)] } else { &windows[..windows.len().min(1)] };
        let (mut closed, mut hidden) = (0, false);
        for window in chosen {
            match self.pc.close(window) {
                Ok(Closed::Gone) => closed += 1,
                Ok(Closed::Hidden) => {
                    closed += 1;
                    hidden = true;
                }
                Ok(Closed::Asks) => {
                    return not(
                        ResultCode::WaitingForUser,
                        format!(
                            "{name} is asking something first, mostly whether to save. The user has to answer it there.{}",
                            so_far(closed)
                        ),
                    );
                }
                Ok(Closed::Still) => {
                    return not(
                        ResultCode::Timeout,
                        format!("{name} was asked to close, but it is still open.{}", so_far(closed)),
                    );
                }
                // With the first window, some programs end, and all their others are gone too.
                Err(result) if closed > 0 && result.code == ResultCode::NotFound => closed += 1,
                Err(result) if closed > 0 => {
                    return not(ResultCode::Failed, format!("{}{}", result.summary, so_far(closed)));
                }
                Err(result) => return result,
            }
        }
        // The user may have meant only one of them: "close this".
        let left = self.running().iter().find(|one| short(&one.name) == name).map_or(0, |one| one.windows.len());
        if hidden {
            return done(format!("The window of {name} is closed. The app itself may still run beside the clock."))
                .telling();
        }
        if left > 0 {
            return done(format!(
                "Closed {} of {name}. {} of it {} still open.",
                if closed == 1 { "one window".to_owned() } else { count(closed, "window", "windows") },
                count(left, "window", "windows"),
                if left == 1 { "is" } else { "are" }
            ))
            .with("still_open", left)
            .telling();
        }
        done(if closed > 1 { format!("Closed all {closed} windows of {name}.") } else { format!("Closed {name}.") })
    }

    pub(super) fn switch(&mut self, wish: &AppSwitchParameters) -> Or<Act<P, O>> {
        if let Some(name) = wish.name.as_deref().filter(|name| !name.trim().is_empty()) {
            let (name, windows) = self.windows_meant(name)?;
            return Ok(Act::everyday(format!("Go to {name}?"), move |hands: &mut Self| {
                match windows.first().map(|window| hands.pc.to_front(window)) {
                    Some(Ok(())) => done(format!("{name} is in front now.")),
                    Some(Err(result)) => result,
                    None => not(ResultCode::NotFound, format!("{name} is not open.")),
                }
            }));
        }
        let Some(direction) = wish.direction else {
            return Err(not(ResultCode::Failed, "It is not clear which app is meant."));
        };
        Ok(Act::everyday("Go to another window?", move |hands: &mut Self| {
            match hands.pc.step(direction == Direction::Previous) {
                Ok(Some(window)) => done(format!("{} is in front now.", hands.name_of_window(&window))),
                Ok(None) => not(ResultCode::NotFound, "There is no other window."),
                Err(result) => result,
            }
        }))
    }

    pub(super) fn resize(&mut self, wish: &AppMinimiseParameters) -> Or<Act<P, O>> {
        let state = wish.state;
        let (to, now) = match state {
            State::Minimise => (Size::Minimised, "is minimised"),
            State::Maximise => (Size::Maximised, "fills the screen now"),
            State::Restore => (Size::Normal, "is back to its normal size"),
        };
        if ["all", "all windows", "everything", "desktop", "sab"].contains(&wish.target.trim().to_lowercase().as_str())
        {
            if state == State::Maximise {
                return Err(not(ResultCode::NotSupported, "One window at a time can fill the screen. Ask which one."));
            }
            let on = state == State::Minimise;
            return Ok(Act::everyday("Show the desktop?", move |hands: &mut Self| match hands.pc.show_desktop(on) {
                Ok(()) => done(if on { "The desktop is in view." } else { "The windows are back." }),
                Err(result) => result,
            }));
        }
        let (name, windows) = self.windows_meant(&wish.target)?;
        Ok(Act::everyday(format!("Change the size of {name}?"), move |hands: &mut Self| {
            match windows.first().map(|window| hands.pc.resize(window, to)) {
                Some(Ok(())) => done(format!("{name} {now}.")),
                Some(Err(result)) => result,
                None => not(ResultCode::NotFound, format!("{name} is not open.")),
            }
        }))
    }
}

fn so_far(closed: usize) -> String {
    if closed == 0 {
        String::new()
    } else {
        format!(" {} of it {} closed.", count(closed, "window", "windows"), if closed == 1 { "is" } else { "are" })
    }
}
