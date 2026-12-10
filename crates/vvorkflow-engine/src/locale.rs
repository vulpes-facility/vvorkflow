//! The locale of the shell of a terminal session (`docs/architecture.md`,
//! "Terminal sessions"): the character encoding of the terminal, UTF-8, in
//! the language and the region of the user.

use std::ffi::OsString;

/// The variables that name a locale, in the order of their priority.
const LOCALE_VARIABLES: [&str; 3] = ["LC_ALL", "LC_CTYPE", "LANG"];

/// The locale variable that a new shell gets, or none when the environment
/// of the engine already names a locale, or the operating system gives none.
///
/// An app that macOS starts from the Finder gets no locale variables, and a
/// shell without them reads each byte of a multibyte character, such as
/// Hangul, as a character of its own. As Terminal.app and iTerm2 do, the
/// shell then gets `LANG` from the language and the region of the user.
pub fn shell_locale() -> Option<(&'static str, String)> {
    locale_for(|name| std::env::var_os(name), user_locale)
}

/// The decision of [`shell_locale`], with the environment and the locale of
/// the user as inputs.
fn locale_for(
    environment: impl Fn(&str) -> Option<OsString>,
    user: impl FnOnce() -> Option<(&'static str, String)>,
) -> Option<(&'static str, String)> {
    let named = LOCALE_VARIABLES
        .iter()
        .any(|name| environment(name).is_some_and(|value| !value.is_empty()));
    if named { None } else { user() }
}

/// macOS: `LANG` as `<language>_<region>.UTF-8` of the current locale of the
/// user, when the system has that locale; otherwise `LC_CTYPE=UTF-8`, which
/// gives the encoding alone, as iTerm2 does.
#[cfg(target_os = "macos")]
fn user_locale() -> Option<(&'static str, String)> {
    use core_foundation_sys::base::CFRelease;
    use core_foundation_sys::locale::{
        CFLocaleCopyCurrent, CFLocaleGetValue, kCFLocaleCountryCode, kCFLocaleLanguageCode,
    };

    // SAFETY: the current locale is an owned object, which this function
    // releases after it reads the two values.
    let locale = unsafe { CFLocaleCopyCurrent() };
    if locale.is_null() {
        return None;
    }
    // SAFETY: the keys are constants of Core Foundation, and each value is a
    // string that the locale owns, or null.
    let (language, region) = unsafe {
        (
            text(CFLocaleGetValue(locale, kCFLocaleLanguageCode)),
            text(CFLocaleGetValue(locale, kCFLocaleCountryCode)),
        )
    };
    // SAFETY: `locale` came from a Copy function.
    unsafe { CFRelease(locale.cast()) };
    if let (Some(language), Some(region)) = (language, region) {
        let name = format!("{language}_{region}.UTF-8");
        if has_locale(&name) {
            return Some(("LANG", name));
        }
    }
    has_locale("UTF-8").then(|| ("LC_CTYPE", "UTF-8".to_owned()))
}

#[cfg(not(target_os = "macos"))]
fn user_locale() -> Option<(&'static str, String)> {
    None
}

/// The text of a Core Foundation string, or none for a null pointer.
///
/// # Safety
///
/// `value` is null or a valid `CFString`.
#[cfg(target_os = "macos")]
unsafe fn text(value: core_foundation_sys::base::CFTypeRef) -> Option<String> {
    use core_foundation_sys::string::{CFStringGetCString, kCFStringEncodingUTF8};

    if value.is_null() {
        return None;
    }
    let mut buffer = [0 as libc::c_char; 64];
    // SAFETY: `value` is a string (the caller's contract), and the length is
    // the length of `buffer`.
    let done = unsafe {
        CFStringGetCString(
            value.cast(),
            buffer.as_mut_ptr(),
            buffer.len() as isize,
            kCFStringEncodingUTF8,
        )
    };
    if done == 0 {
        return None;
    }
    // SAFETY: `CFStringGetCString` wrote a C string into `buffer`.
    let text = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) };
    Some(text.to_string_lossy().into_owned()).filter(|text| !text.is_empty())
}

/// Whether the C library of the system has this character encoding locale.
#[cfg(target_os = "macos")]
fn has_locale(name: &str) -> bool {
    let Ok(name) = std::ffi::CString::new(name) else {
        return false;
    };
    // SAFETY: `name` is a C string, and a null base asks for a new locale,
    // which this function frees. `newlocale` changes no state of the process.
    unsafe {
        let locale = libc::newlocale(libc::LC_CTYPE_MASK, name.as_ptr(), std::ptr::null_mut());
        if locale.is_null() {
            return false;
        }
        libc::freelocale(locale);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn environment(
        set: &'static [(&'static str, &'static str)],
    ) -> impl Fn(&str) -> Option<OsString> {
        move |name| {
            set.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| OsString::from(value))
        }
    }

    #[test]
    fn a_locale_of_the_environment_stays() {
        for set in [
            &[("LANG", "en_US.UTF-8")][..],
            &[("LC_ALL", "C")],
            &[("LC_CTYPE", "UTF-8")],
        ] {
            let found = locale_for(environment(set), || {
                Some(("LANG", "ko_KR.UTF-8".to_owned()))
            });
            assert_eq!(found, None, "{set:?}");
        }
    }

    #[test]
    fn with_no_locale_or_an_empty_one_the_shell_gets_the_locale_of_the_user() {
        for set in [&[][..], &[("LANG", "")]] {
            let found = locale_for(environment(set), || {
                Some(("LANG", "ko_KR.UTF-8".to_owned()))
            });
            assert_eq!(found, Some(("LANG", "ko_KR.UTF-8".to_owned())), "{set:?}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_locale_of_the_user_on_macos_is_a_utf8_locale_of_the_system() {
        let (name, value) = user_locale().expect("macOS has a UTF-8 locale");
        assert!(value.ends_with("UTF-8"), "{name}={value}");
        assert!(has_locale(&value), "{name}={value}");
    }
}
