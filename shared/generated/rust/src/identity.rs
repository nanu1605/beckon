// Generated from shared/app-identity.json by "npm run generate" in shared/. Do not edit.

/// The short name, for texts that are put together while compiling, such as `concat!("Open ", short_name!())`.
#[macro_export]
macro_rules! short_name {
    () => {
        "Beckon"
    };
}

/// What the product is called in its own texts.
pub const SHORT_NAME: &str = "Beckon";
/// The full name, for stores and installers.
pub const PRODUCT_NAME: &str = "Beckon: Voice Assistant";
/// Tells the app from all others.
pub const APP_ID: &str = "in.jainavinfotech.beckon";
/// Who makes it.
pub const COMPANY_NAME: &str = "Jainav Infotech Private Limited";
/// The website.
pub const WEBSITE_HOST: &str = "beckon.jainavinfotech.in";
/// The server.
pub const API_HOST: &str = "api.beckon.jainavinfotech.in";
/// The test server.
pub const STAGING_API_HOST: &str = "staging.beckon.jainavinfotech.in";
