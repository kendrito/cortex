# Toolchain (installed by the orchestrator, 2026-11-13, owner request)

Owner decision 1 is DONE: Rust and a C++ compiler are installed on this machine (user scope, nothing system-wide).

| Tool | Version | Absolute path |
|---|---|---|
| rustup, cargo, rustc, clippy, rustfmt | Rust 1.100.0 stable, host `x86_64-pc-windows-gnu`, profile minimal + clippy + rustfmt | `%USERPROFILE%\.cargo\bin` (toolchains in `%USERPROFILE%\.rustup`) |
| g++, gcc, ar, make, cmake, ninja | GCC 16.2.0, MinGW-w64 14.0.0 (msvcrt, posix threads, seh), WinLibs r3 | `%USERPROFILE%\AppData\Local\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.MSVCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin` |

**PATH:** both folders are on the user PATH for NEW logins, but processes started before the install (this build's agents) do not see them. Every Rust or C++ command must prepend them, for example in PowerShell:
`$env:PATH = "%USERPROFILE%\.cargo\bin;%USERPROFILE%\AppData\Local\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.MSVCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin;" + $env:PATH`
A toolchain check must test these absolute paths, not only `where`.

**Not installed:** MSVC (`cl`) and Visual Studio Build Tools (about 7 GB; C: has about 7 GB free). Rust uses the GNU target, so no MSVC linker is needed. The `cpp->rust` adapter and L5 use g++ and the GNU target; Rust and g++ objects link together (checked: a Rust binary calling an `extern "C"` C++ function using std::vector, linked with `-l static=... -l stdc++`).

**Corpus check:** json11 (`integrations/aidlc/test/fixtures/corpus/cpp/json11`) builds and its own test.cpp runs green with
`g++ -std=c++11 -O2 -include cstdint json11.cpp test.cpp -o json11_test.exe`.
The `-include cstdint` is required: json11 v1.0.0 uses `uint8_t` without including `<cstdint>`, which GCC 16 rejects. Do not edit the corpus; pass the flag (the L5 capture and the adapter's original-build step need it).

**Network:** cargo fetches from crates.io only under the campaign network consent rules of MASTER-PLAN B.4 (offline first when a lock file exists).

## Check at wave 7 start (2026-11-13)

Both folders prepended to PATH, tools called by absolute path:
- `%USERPROFILE%\.cargo\bin`: cargo 1.100.0, rustc 1.100.0, clippy 0.1.100; rustup show: default host x86_64-pc-windows-gnu, toolchain stable-x86_64-pc-windows-gnu active, target x86_64-pc-windows-gnu installed.
- WinLibs `...\mingw64\bin` (folder in the table above): g++ 16.2.0 (MinGW-W64 x86_64-msvcrt-posix-seh, r3), GNU ar 2.47.
- json11 corpus: `g++ -std=c++11 -O2 -include cstdint json11.cpp test.cpp -o json11_test.exe` built (exit 0) and ran (exit 0), output correct. Scratch folder deleted.
Result: PASS, nothing missing.

## Check before L5 (2026-11-14)

Both folders prepended to PATH, tools called by absolute path:
- %USERPROFILE%\.cargo\bin: cargo 1.100.0, rustc 1.100.0, clippy 0.1.100; active toolchain stable-x86_64-pc-windows-gnu.
- WinLibs mingw64\bin (folder in the table above): g++ 16.2.0 (r3), GNU ar 2.47.
- json11 corpus: g++ -std=c++11 -O2 -include cstdint json11.cpp test.cpp -o json11_test.exe built (exit 0) and ran (exit 0). Scratch folder deleted.
Result: PASS, nothing missing.
