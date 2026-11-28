// Interactive Telegram setup for the dedicated Job Hunter bot. Never prints the token.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { CHAT_SERVICE, TOKEN_SERVICE, getTelegramSecrets, sendTelegram, telegramApi, escapeHtml } from "../src/notify/telegram.js";
import { currentUser, readKeychain } from "../src/mail/secrets.js";

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q: string) => (await rl.question(q)).trim();
const user = currentUser();

function store(service: string, withPrompt: boolean, value?: string): boolean {
  const args = ["add-generic-password", "-U", "-a", user, "-s", service, "-w"];
  if (!withPrompt && value !== undefined) args.push(value);
  // With no value after -w, macOS prompts for it (hidden input).
  return spawnSync("/usr/bin/security", args, { stdio: withPrompt ? "inherit" : ["ignore", "ignore", "ignore"] }).status === 0;
}

async function main() {
  let secrets = getTelegramSecrets();
  if (secrets) {
    console.log("Token və chat id Keychain-də artıq var. / Token and chat id already in Keychain.");
  } else {
    console.log(`
Telegram qurulumu (Job Hunter üçün ayrıca bot)
1) Telegram-da @BotFather-ə yaz: /newbot -> ad və username ver -> token al.
2) Token-i Keychain-ə yaz. İki yol:
   a) ${"bin/secret (agent-company repo) set JOBHUNTER_TG_TOKEN"}
   b) bu skript özü soruşacaq (yazdığın görünməyəcək).
3) Yaratdığın bota Telegram-da /start yaz.
(Tədqiqat botundan istifadə olunmur, yalnız bu ayrıca bot.)
`);
    if (!readKeychain(TOKEN_SERVICE, user)) {
      if ((await ask("Token-i indi yazmaq istəyirsən? (y/N) ")).toLowerCase() !== "y") { console.log("Dayandırıldı."); rl.close(); return; }
      if (!store(TOKEN_SERVICE, true)) { console.log("FAIL: token saxlanmadı"); rl.close(); process.exit(1); }
    }
    const token = readKeychain(TOKEN_SERVICE, user);
    if (!token) { console.log("FAIL: token tapılmadı"); rl.close(); process.exit(1); }

    await ask("Botuna /start yazdın? Enter bas, sonra 60 saniyə gözləyirəm... ");
    let found: { id: number; label: string; offset: number } | null = null;
    const deadline = Date.now() + 60_000;
    let offset = 0;
    while (!found && Date.now() < deadline) {
      try {
        const ups = await telegramApi<{ update_id: number; message?: { chat?: { id?: number; type?: string }; from?: { first_name?: string; username?: string } } }[]>(
          "getUpdates", { offset, timeout: 10, allowed_updates: ["message"] }, { token, timeoutMs: 20_000 });
        for (const u of ups) {
          offset = u.update_id + 1;
          const m = u.message;
          if (m?.chat?.type === "private" && typeof m.chat.id === "number") {
            found = { id: m.chat.id, label: `${m.from?.first_name ?? ""} ${m.from?.username ? "@" + m.from.username : ""}`.trim(), offset };
            break;
          }
        }
      } catch (e) {
        console.log(`Xəta: ${(e as Error).message}`); // already token-redacted
        break;
      }
    }
    if (!found) { console.log("Şəxsi çat tapılmadı. Yenidən cəhd et."); rl.close(); process.exit(1); }
    console.log(`Tapıldı: ${found.label || "(adsız)"}`);
    if ((await ask("Bu sənsən? Chat id saxlanılsın? (y/N) ")).toLowerCase() !== "y") { console.log("Ləğv edildi."); rl.close(); return; }
    if (!store(CHAT_SERVICE, false, String(found.id))) { console.log("FAIL: chat id saxlanmadı"); rl.close(); process.exit(1); }
    await telegramApi("getUpdates", { offset: found.offset, timeout: 0 }, { token }).catch(() => {}); // acknowledge /start
    secrets = getTelegramSecrets();
  }
  if (!secrets) { console.log("FAIL: Keychain-də məlumat yoxdur"); rl.close(); process.exit(1); }
  if ((await ask("Test mesajı göndərilsin? (y/N) ")).toLowerCase() === "y") {
    try {
      await sendTelegram(`<b>Job Hunter</b>: ${escapeHtml("test mesajı, qurulum uğurlu.")}`, { secrets, force: true });
      console.log("OK: test mesajı göndərildi.");
    } catch (e) {
      console.log(`FAIL: ${(e as Error).message}`);
    }
  }
  rl.close();
}
main();
