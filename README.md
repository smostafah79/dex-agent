# dex-agent

A lightweight, modular **Rust CLI AI Agent** for Debian-based Linux systems with **unlimited API key / provider failover**, automatic rate-limit cooldown routing, and guarded filesystem & Bash tool execution.

## Features
- **Unlimited Provider Pool:** Add as many Gemini or OpenAI-compatible API keys/models as you want in `config.toml`.
- **Automatic Failover & Cooldown:** Seamlessly switches to the next available key on `429`, `402`, `5xx`, or timeouts without losing conversation history.
- **Canonical Context:** Preserves full chat and tool-call history even when switching models or providers mid-task.
- **Pluggable Adapters:** Built-in support for native **Google Gemini REST API** and **OpenAI-compatible APIs** (DeepSeek, OpenRouter, Groq, Ollama, etc.).
- **Safety Modes:** Choose between `ask` (default), `auto-edit`, and `auto` (with a built-in catastrophic command denylist).

---

## Installation (Debian / Ubuntu)

### 1. Install Prerequisites & Rust
If Rust (`cargo`) is not already installed on your system:
```bash
sudo apt update && sudo apt install -y build-essential pkg-config curl git
curl --proto '=https' --tlsv1.2 -sSf [https://sh.rustup.rs](https://sh.rustup.rs) | sh -s -- -y
source "$HOME/.cargo/env"
```
Verify:
```bash
cargo --version
```

### 2. Clone & Build
```bash
git clone [https://github.com/YOUR_USERNAME/dex-agent.git](https://github.com/YOUR_USERNAME/dex-agent.git)
cd dex-agent
cargo build --release
```
The compiled binary will be generated at `target/release/dex-agent`.

### 3. Install Binary to PATH
```bash
mkdir -p ~/.local/bin
install -m 755 target/release/dex-agent ~/.local/bin/dex-agent
```
Add `~/.local/bin` to your shell `PATH`:
* **For Zsh:**
  ```bash
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
  ```
* **For Bash:**
  ```bash
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
  ```
Verify:
```bash
which dex-agent
```

---

## Configuration

### 1. Create the Config File
```bash
mkdir -p ~/.config/dex-agent
cp config.example.toml ~/.config/dex-agent/config.toml
chmod 600 ~/.config/dex-agent/config.toml
```

### 2. Add Your API Keys
**Option A — Environment Variables (Recommended):**
Add your keys to `~/.zshrc` (or `~/.bashrc`):
```bash
export GEMINI_API_KEY_1="YOUR_KEY_1"
export GEMINI_API_KEY_2="YOUR_KEY_2"
export GEMINI_API_KEY_3="YOUR_KEY_3"
export GEMINI_API_KEY_4="YOUR_KEY_4"
```
Reload your shell (`source ~/.zshrc`), and reference them in `config.toml` with `"env:GEMINI_API_KEY_1"`.

**Option B — Direct in `config.toml`:**
Replace `"env:GEMINI_API_KEY_1"` with your literal key string (safe locally since the file has `chmod 600` permissions).

### Example `config.toml`
```toml
[agent]
max_steps = 25
bash_timeout_seconds = 60
request_timeout_seconds = 90
max_cooldown_wait_seconds = 30

[[providers]]
name = "gemini-lite-1"
kind = "gemini"
model = "gemini-3.5-flash-lite"
api_key = "env:GEMINI_API_KEY_1"
priority = 10
cooldown_seconds = 60
enabled = true

[[providers]]
name = "gemini-lite-2"
kind = "gemini"
model = "gemini-3.5-flash-lite"
api_key = "env:GEMINI_API_KEY_2"
priority = 20
cooldown_seconds = 60
enabled = true
```

---

## Usage

Start interactive mode in your current directory:
```bash
dex-agent
```

Useful CLI flags:
```bash
# Run with auto-edit mode inside a specific project folder
dex-agent --mode auto-edit --workdir ~/projects/my-app

# Run a one-shot prompt (non-interactive)
dex-agent -p "Check the project structure and summarize it"

# Use a custom config file path
dex-agent --config /path/to/config.toml
```

### Slash Commands
| Command | Description |
| --- | --- |
| `/status` | Show all providers, priority, model, status (`READY` / `COOLDOWN`), and request/error counts |
| `/switch <name>` | Manually switch/pin a specific provider |
| `/mode <ask\|auto-edit\|auto>` | Change execution safety mode on the fly |
| `/reload` | Reload `config.toml` without losing conversation history |
| `/clear` | Reset conversation history |
| `/help` | Show available commands |
| `/exit` | Quit `dex-agent` |

---

## Troubleshooting

### HTTP 403 HTML Error (VPN / Proxy / IPv6)
If you receive an HTML `403 Forbidden` page instead of JSON, your terminal traffic is likely bypassing your proxy or leaking over IPv6. Pass your local HTTP proxy port when running `dex-agent`:
```bash
HTTP_PROXY="[http://127.0.0.1](http://127.0.0.1):PORT" HTTPS_PROXY="[http://127.0.0.1](http://127.0.0.1):PORT" dex-agent
```
You can also create an alias in `~/.zshrc` / `~/.bashrc`:
```bash
alias dex-agent='HTTP_PROXY=[http://127.0.0.1:10809](http://127.0.0.1:10809) HTTPS_PROXY=[http://127.0.0.1:10809](http://127.0.0.1:10809) command dex-agent'
```
