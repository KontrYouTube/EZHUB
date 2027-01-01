//! The verified private desktop gets a normal current-user shell shortcut, not a privileged launcher.
use std::path::Path;

const LINK_FILE: &str = "Вернуться в приложение.lnk";
const FALLBACK_LINK_FILE: &str = "Вернуться в приложение (ClubShell).lnk";

/// No caller-provided path or command is accepted. A normal launch reconnects the Agent and closes maintenance.
#[cfg(windows)]
pub(super) fn create() -> anyhow::Result<()> {
    std::thread::spawn(create_windows)
        .join()
        .map_err(|_| anyhow::anyhow!("return shortcut thread failed"))?
}

#[cfg(not(windows))]
pub(super) fn create() -> anyhow::Result<()> {
    Ok(())
}

fn is_shell_executable(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("clubshell-shell.exe"))
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn create_windows() -> anyhow::Result<()> {
    use anyhow::{bail, Context};
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
    };
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, IShellLinkW, SHGetKnownFolderPath, ShellLink, KF_FLAG_DEFAULT,
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: only created after successful apartment initialization on this thread.
            unsafe { CoUninitialize() };
        }
    }
    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }
    let exe = std::env::current_exe()?;
    if !is_shell_executable(&exe) {
        bail!("return shortcut requires the ClubShell executable");
    }
    let work_dir = exe.parent().context("ClubShell parent directory missing")?;
    let exe_wide = wide(&exe);
    let work_wide = wide(work_dir);

    // SAFETY: all COM calls and their pointers are confined to this thread; the wide strings
    // remain live for every call, and the OS-owned Desktop path is released once.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = Apartment;
        let raw = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None)?;
        let desktop = raw.to_string();
        CoTaskMemFree(Some(raw.0 as *const core::ffi::c_void));
        let desktop = PathBuf::from(desktop?);

        // Do not overwrite a user's own shortcut of the same name.
        let mut destination = None;
        for name in [LINK_FILE, FALLBACK_LINK_FILE] {
            let path = desktop.join(name);
            if !path.exists() {
                destination = Some(path);
                break;
            }
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            let persist: IPersistFile = link.cast()?;
            let path_wide = wide(&path);
            if persist.Load(PCWSTR(path_wide.as_ptr()), STGM_READ).is_ok() {
                let mut target = [0u16; 32768];
                let mut arguments = [0u16; 1024];
                if link.GetPath(&mut target, std::ptr::null_mut(), 0).is_ok()
                    && link.GetArguments(&mut arguments).is_ok()
                    && arguments[0] == 0
                {
                    let end = target.iter().position(|&c| c == 0).unwrap_or(target.len());
                    if String::from_utf16_lossy(&target[..end])
                        .eq_ignore_ascii_case(&exe.to_string_lossy())
                    {
                        // Existing equivalent link is already sufficient.
                        return Ok(());
                    }
                }
            }
        }
        let destination = destination.context("return shortcut name already occupied")?;
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(PCWSTR(exe_wide.as_ptr()))?;
        link.SetWorkingDirectory(PCWSTR(work_wide.as_ptr()))?;
        let persist: IPersistFile = link.cast()?;
        // Write a new link at an unused local filename and atomically claim its visible name.
        let temporary = desktop.join(format!(".clubshell-return-{}.lnk", uuid::Uuid::new_v4()));
        let temporary_wide = wide(&temporary);
        let saved = persist.Save(PCWSTR(temporary_wide.as_ptr()), true);
        if saved.is_err() {
            let _ = std::fs::remove_file(&temporary);
            saved?;
        }
        let result = std::fs::hard_link(&temporary, &destination);
        let _ = std::fs::remove_file(&temporary);
        result?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn return_shortcut_targets_only_the_fixed_shell_executable_name() {
        assert!(is_shell_executable(Path::new("clubshell-shell.exe")));
        assert!(is_shell_executable(Path::new("ClubShell-Shell.EXE")));
        assert!(!is_shell_executable(Path::new("powershell.exe")));
        assert!(!is_shell_executable(Path::new("clubshell-shell.exe.cmd")));
        assert!(LINK_FILE.ends_with(".lnk") && FALLBACK_LINK_FILE.ends_with(".lnk"));
    }
}
