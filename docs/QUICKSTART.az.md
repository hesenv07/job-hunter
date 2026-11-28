# Job Hunter: qısa quraşdırma (Azərbaycanca)

Job Hunter sənin Mac-ında hər gün özü işləyir:
- iş tapır və CV-nə görə bal verir (0–100);
- Greenhouse, Lever, Ashby və Workable formalarına müraciət edir;
- şirkətlərin saytında açıq yazılmış `jobs@` və `careers@` ünvanlarına qısa email göndərir;
- cavabları izləyir;
- hər gün Telegram-da hesabat göndərir.

Bütün data sənin Mac-ında qalır:
```
~/Library/Application Support/JobHunter/data
```

## 0. Lazım olanlar
- Node 22: `brew install node@22`
- Google Chrome
- Claude Code (`claude`), Max hesabı ilə login olunmuş. AI hissəsi API key xərcləmir.
- 2-Step Verification açıq olan Gmail

## 1. Quraşdır
```sh
cd job-hunter
npm run install:mac
```
Bu əmr proqramı build edir və `~/Library/Application Support/JobHunter/app` qovluğuna köçürür. Sonra 3 launchd agent qurur:
- hər gün 09:30 run (Mac yatıbsa, oyananda; söndürülübsə, login-dən sonra);
- 20:00 axşam hesabatı;
- dashboard: http://127.0.0.1:4310

## 2. CV-ni qoy
CV-ni (PDF, mətn seçilə bilən) bu qovluğa qoy:
```
~/Library/Application Support/JobHunter/data/cv/
```
- Qovluqdakı ən yeni fayl aktiv CV sayılır.
- CV-ni yeniləyəndə yeni faylı ora at. Proqram yeni versiyanı tanıyır və hansı versiyanın daha çox cavab aldığını ölçür.
- Proqram CV-ni heç vaxt dəyişmir, yalnız təklif verir.

## 3. Faktlar faylını doldur
```
~/Library/Application Support/JobHunter/data/profile-facts.yaml
```
- Bu fayl install zamanı nümunədən yaranır (Jane Doe).
- **Hamısını öz real məlumatınla dəyiş**: ad, email, telefon, LinkedIn, iş icazəsi (`work_authorization`), sponsorship, relocation, notice period, maaş gözləntisi, dillər.
- `how_did_you_hear` üçün doğru cavab yaz, məsələn "Job board".
- Formadakı suallar **yalnız bu fayldan** cavablanır. Cavabı burada olmayan məcburi sual çıxsa, müraciət "səndən gözləyir" siyahısına düşür.
- Fayl nümunə dəyərlərlə qalsa, proqram müraciət etməz.

## 4. Gmail
```sh
npm run setup:gmail
```
1. https://myaccount.google.com/apppasswords səhifəsində "Job Hunter" adlı App Password yarat.
2. Skript Gmail ünvanını soruşur.
3. Sonra macOS özü parolu soruşur. Parolu sən yazırsan, ekranda görünmür. Parol Keychain-də saxlanır (`job-hunter-gmail`).
4. Skript SMTP və IMAP girişini yoxlayır: OK və ya FAIL.

## 5. Telegram (gündəlik hesabat)
Bot artıq qurulub (Keychain: `JOBHUNTER_TG_TOKEN` və `JOBHUNTER_TG_CHAT_ID`). Yoxlamaq üçün:
```sh
npm run setup:telegram
```
Skript açarları tapır və test mesajı göndərmək üçün y/N soruşur.

Bot hesabatda bunları göndərir:
- tapılan işlər;
- müraciətlər (şirkət, rol, ölkə, bal, link);
- göndərilən email-lər (yalnız domen);
- cavablar;
- "səndən gözləyir" siyahısı;
- CV-nin 3 əsas problemi və ümumi rəqəmlər.

Müsahibə dəvəti gələndə dərhal ayrıca mesaj gəlir.

Bota bu əmrləri yaza bilərsən: `/status`, `/today`, `/pause`, `/resume`. Bot başqa heç kimə cavab vermir.

## 6. Yoxla
```sh
node "$HOME/Library/Application Support/JobHunter/app/dist/src/cli.js" doctor
```
Hamısı `OK` olmalıdır: cv, facts, gmail, telegram, claude.

## 7. İlk dry-run
http://127.0.0.1:4310 aç və "İndi işə sal (dry-run)" düyməsini bas.

Dry-run hər şeyi edir, amma müraciəti göndərmir və email atmır. Formalar doldurulur və screenshot çəkilir.

Sonra bunlara bax:
- **İşlər**: tapılan işlər və ballar. Bal həddi default 70-dir, Ayarlar-da dəyişə bilərsən.
- **Müraciətlər**: doldurulmuş formaların screenshot-ları, cover letter-lər.
- **Email-lər**: göndəriləcək məktublar və ünvanın tapıldığı səhifə.
- **CV**: problemlər və təkliflər.

## 8. Canlıya keç
Ayarlar-da **dry-run**-u söndür və yadda saxla. Bundan sonra hər gün avtomatik işləyir.

Limitlər:
- gündə 25 müraciət;
- gündə 12 email: 5-dən başlayır, hər gün +2;
- email-lər arasında ən azı 3 dəqiqə;
- 7 gündən sonra 1 follow-up;
- eyni şirkətə 60 gün ərzində təkrar müraciət yoxdur.

## Təhlükəsizlik düymələri
- **Kill switch**: dashboard-da qırmızı düymə, və ya:
  ```sh
  touch ~/Library/Application\ Support/JobHunter/data/KILL
  ```
  Kill switch açıq olanda heç nə göndərilmir.
- **Pause**: Ayarlar-da, və ya Telegram-da `/pause`.
- **Blacklist**: şirkət, açar söz, ölkə.
- **Audit**: hər addımın qeydi.
- LinkedIn və Indeed-ə proqram toxunmur. Orada tapdığın linkləri Ayarlar → "Əl ilə linklər" bölməsinə əlavə edə bilərsən.

## Tez-tez lazım olanlar
| Nə | Necə |
|---|---|
| Yeniləmə | `git pull && npm run install:mac` |
| Silmək | `npm run uninstall:mac` (data qalır) |
| Log-lar | `~/Library/Application Support/JobHunter/data/logs/` |
| CV analizi indi | dashboard → CV → "Yenidən analiz et" |
