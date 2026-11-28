// Prints OK/FAIL only. Usage: tsx src/mail/verify.ts [--save-address <addr>]
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { loadSettings, saveSettings } from "../config/settings.js";
import { getGmailAppPassword } from "./secrets.js";

async function main() {
  const i = process.argv.indexOf("--save-address");
  if (i >= 0) {
    try {
      saveSettings({ gmailAddress: String(process.argv[i + 1] ?? "") });
      console.log("settings: OK");
    } catch {
      console.log("settings: FAIL (invalid address)");
      process.exit(1);
    }
    return;
  }
  const address = loadSettings().gmailAddress;
  const pass = address ? getGmailAppPassword(address) : null;
  if (!address || !pass) {
    console.log("SMTP: FAIL (address or Keychain password missing)");
    console.log("IMAP: FAIL (address or Keychain password missing)");
    process.exit(1);
  }
  let ok = true;
  try {
    await nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: address, pass } }).verify();
    console.log("SMTP: OK");
  } catch { console.log("SMTP: FAIL"); ok = false; }
  try {
    const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: address, pass }, logger: false });
    await c.connect();
    await c.logout();
    console.log("IMAP: OK");
  } catch { console.log("IMAP: FAIL"); ok = false; }
  process.exit(ok ? 0 : 1);
}
main();
