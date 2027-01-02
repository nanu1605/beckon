//! Whether this app is too old for the server (spec 13.13).

/// Whether one version comes before another: 0.9.1 before 0.10.0.
pub fn is_older(version: &str, than: &str) -> bool {
    let numbers = |text: &str| -> Vec<u32> { text.split('.').map_while(|part| part.parse().ok()).collect() };
    numbers(version) < numbers(than)
}

#[cfg(test)]
mod tests {
    use super::is_older;

    #[test]
    fn versions_are_compared_number_by_number() {
        assert!(is_older("0.9.1", "0.10.0") && is_older("0.4.2", "0.5.0") && is_older("1.0", "1.0.1"));
        assert!(!is_older("0.5.0", "0.5.0") && !is_older("1.0.0", "0.9.9") && !is_older("0.5.0", "0.1.0"));
        assert!(!is_older("0.5.0", ""));
    }
}
