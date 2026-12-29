import { platform } from "@tauri-apps/plugin-os";

export function installHint() {
  switch (platform()) {
    case "windows": return "";
    case "macos": return "Run brew install streamlink ffmpeg in Terminal.";
    default: return "Install Streamlink and FFmpeg with your package manager. On Ubuntu, run sudo apt install streamlink ffmpeg";
  }
}
