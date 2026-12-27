# dex-agent

A lightweight, fast, production-ready Linux CLI AI coding and system-administration agent written in Rust for Debian-based systems.

## Features

- **Unlimited providers & API keys** loaded from `~/.config/dex-agent/config.toml` (supports `env:VAR_NAME` or literal keys).
- **Seamless automatic failover & cooldown routing**: HTTP `429`, quota errors (`402`/`403`/body quota markers), `5xx` server errors, and network timeouts trigger per-provider cooldown (honoring `Retry-After`) and retry transparently on the next provider in priority order with 100% preserved conversation context.
- **Canonical internal protocol** (`src/types.rs`) enabling mid-task hops across different models and providers (e.g., Gemini -> DeepSeek -> local Ollama).
- **Debian Linux toolset**: `read_file`, `write_file`, `edit_file`, `list_dir`, `search_files`, and `run_bash` with configurable timeout and safe UTF-8 truncation.
- **Safety modes**: `ask` (default), `auto-edit`, and `auto` (hardcoded catastrophic shell denylist always enforced).
- **Hot-reload**: run `/reload` after editing `config.toml` without losing chat history.

## Debian Build & Install

```bash
# 1. Install Debian build dependencies
sudo apt update && sudo apt install -y build-essential pkg-config curl git

# 2. Install Rust toolchain (if not already installed)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"

# 3. Build optimized release binary (uses rustls-tls; no OpenSSL dev headers required)
cargo build --release

# 4. Install binary into ~/.local/bin
mkdir -p ~/.local/bin
install -m 755 target/release/dex-agent ~/.local/bin/dex-agent

# 5. Ensure ~/.local/bin is on PATH (add to ~/.bashrc if missing)
grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' ~/.bashrc || \
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc

# 6. Create config file
mkdir -p ~/.config/dex-agent
cp config.example.toml ~/.config/dex-agent/config.toml
chmod 600 ~/.config/dex-agent/config.toml
```

## Export API Keys & Run

```bash
export GEMINI_API_KEY_1="your-key-1"
export GEMINI_API_KEY_2="your-key-2"
export GEMINI_API_KEY_3="your-key-3"
export GEMINI_API_KEY_4="your-key-4"

# Interactive REPL
dex-agent

# Override safety mode or config path
dex-agent --mode auto-edit --workdir /path/to/repo

# One-shot prompt
dex-agent -p "Check disk usage and inspect failed systemd units"
```
