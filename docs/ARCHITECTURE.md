# paritest — Architecture

> Claude Code için çok platformlu, çoklu ajanlı QA plugin'i. Tek bir platformdan bağımsız test spec'i web, Android ve iOS'ta koşar; bağımsız bir doğrulayıcı ajan sonucu kanıta dayanarak değerlendirir; platformlar arası tutarsızlıklar tek bir parity raporunda gösterilir.

---
## 1. Ürün tanımı

Tek bir platformdan bağımsız test senaryosu (spec) yazılır. Bu senaryo **web, Android ve iOS'ta paralel** koşar. Ayrı ajanlar sonucu **kanıta dayanarak** doğrular, platformlar arasındaki **tutarsızlıkları (parity diff)** çıkarır ve hataları sınıflandırıp rapor eder.

### Mevcut araçlardan farkı

Cihaz süren MCP'ler zaten var: Playwright MCP, mobile-mcp, Appium MCP, Maestro MCP. Biz bunları yeniden yazmıyoruz, üstlerine şunları ekliyoruz:

1. **Platformdan bağımsız spec DSL'i.** Aynı step id'leri üç platformda da geçerli olduğu için sonuçlar adım adım hizalanabiliyor.
2. **Rol ayrımı.** Koşan ajan (runner) sonuca karar vermez. Kararı yalnızca kanıtı gören ayrı bir ajan (oracle) verir. Böylece ajan kendi işini notlandırmamış olur.
3. **Parity diff.** "Android'de fiyat görünüyor, iOS'ta görünmüyor" türünden platformlar arası farkları otomatik bulur ve beklenen farkları (mağaza fiyatı, sistem diyaloğu) ayıklar.
4. **"LLM keşfeder, kod tekrar oynatır."** Başarılı bir ajan koşusu Playwright `.spec.ts` ya da Maestro `.yaml` olarak dışa aktarılır. Regresyon koşuları LLM'siz ve ucuz olur, LLM yalnızca hata çıktığında devreye girer.
5. **Abonelik ve satın alma akışları birinci sınıf senaryodur.** Sandbox satın alma, restore ve paywall parity'si hazır şablon olarak gelir.

---

## 2. Katmanlı mimari

```
┌──────────────────────────────────────────────────────────────────────┐
│ L4  Giriş noktaları: skills (/paritest:qa, /paritest:doctor …)       │
├──────────────────────────────────────────────────────────────────────┤
│ L3  Orkestrasyon: workflows/ (run.js, explore.js, regress.js)        │
│     → deterministik fan-out, faz yönetimi, try/finally ile cihaz iadesi │
├──────────────────────────────────────────────────────────────────────┤
│ L2  Ajanlar (agents/): planner · runners(web/android/ios) · oracle   │
│     parity-analyst · triage · healer · coordinator                   │
├──────────────────────────────────────────────────────────────────────┤
│ L1  qa-core MCP (bizim): spec, run, cihaz kiralama, adım/kanıt kaydı,│
│     verdict, parity diff, flake geçmişi, rapor, replay export, import│
├──────────────────────────────────────────────────────────────────────┤
│ L0  Sürücü MCP'ler (hazır): Playwright MCP (web) · mobile-mcp        │
│     (Android/iOS sim) · Maestro CLI (replay, CI) · ileride Appium/   │
│     BrowserStack adaptörü                                            │
├──────────────────────────────────────────────────────────────────────┤
│ Yan katman: hooks (izleme, host guard, doctor) · CI şablonları       │
└──────────────────────────────────────────────────────────────────────┘
```

**Kritik karar: sürücülere doğrudan değil, qa-core'un "driver gateway"i üzerinden erişilir (§5.0).** Claude Code bir MCP sunucusunu oturum başına **tek süreç** olarak başlatır. Paralel çalışan iki web runner'ı aynı Playwright MCP sürecini, yani aynı tarayıcıyı paylaşır ve birbirinin sekmesini bozar. mobile-mcp'de "aktif cihaz" global bir durumsa Android ve iOS runner'ları da aynı şekilde çakışır. Bu yüzden runner'lar sürücü MCP'lerini doğrudan görmez. qa-core her cihaz kiralaması (lease) için ayrı bir sürücü alt süreci açar ve çağrıları ona yönlendirir.

**Temel ilke:** Durumun tamamı (run, adım, kanıt, verdict) qa-core'da tutulur. Ajanlar birbirine uzun metin aktarmaz, **id** aktarır (`runId`, `specId`, `evidenceId`). Bu sayede workflow script'i ve ajanların context'leri küçük kalır, her şey sonradan denetlenebilir.

---

## 3. Repo yapısı

Repo kökü bir **marketplace**, plugin ise bir alt klasör olacak. Sebep: plugin kökünde duran `CLAUDE.md` context'e yüklenmiyor ve validator uyarı veriyor. Geliştirme dokümanları, örnek uygulama ve CI şablonları plugin'in dışında kalmalı.

```
paritest/                              # repo kökü = marketplace
├── .claude-plugin/
│   └── marketplace.json               # source: ./plugins/paritest
├── docs/ARCHITECTURE.md               # bu belge
├── plugins/paritest/                  # PLUGIN KÖKÜ
│   ├── .claude-plugin/plugin.json
│   ├── .mcp.json
│   ├── agents/
│   │   ├── planner.md
│   │   ├── coordinator.md
│   │   ├── runners/web.md             # → paritest:runners:web
│   │   ├── runners/android.md
│   │   ├── runners/ios.md
│   │   ├── oracle.md
│   │   ├── parity-analyst.md
│   │   ├── triage.md
│   │   └── healer.md
│   ├── skills/
│   │   ├── qa/SKILL.md                # kullanıcı giriş noktası
│   │   ├── spec-authoring/SKILL.md    # DSL referansı + örnekler
│   │   ├── platform-quirks/SKILL.md   # sistem diyalogları, klavye, WebView, Expo
│   │   ├── subscription-testing/SKILL.md
│   │   └── doctor/SKILL.md
│   ├── workflows/
│   │   ├── run.js                     # /paritest:run
│   │   ├── explore.js                 # /paritest:explore
│   │   └── regress.js                 # /paritest:regress
│   ├── hooks/hooks.json
│   ├── scripts/                       # doctor.mjs, notify-fail.mjs
│   ├── schema/spec.schema.json
│   └── servers/qa-core/               # TypeScript MCP sunucusu
│       ├── src/
│       │   ├── index.ts               # MCP stdio bootstrap
│       │   ├── tools/                 # spec.ts run.ts device.ts step.ts evidence.ts
│       │   │                          # verdict.ts parity.ts flake.ts report.ts export.ts import.ts
│       │   ├── db/                    # SQLite şema + migration
│       │   ├── parity/                # hizalama + normalizasyon + diff
│       │   ├── compile/               # spec+trace → Playwright / Maestro
│       │   └── devices/               # adb, simctl, playwright tespiti + lease
│       ├── test/                      # vitest
│       └── dist/index.js              # esbuild tek dosya bundle (commit'lenir)
├── examples/
│   ├── demo-app/                      # Expo + react-native-web: tek kod, 3 platform
│   └── specs/                         # login.yaml, paywall-monthly.yaml, onboarding.yaml
└── ci/github/
    ├── paritest-web.yml
    ├── paritest-android.yml
    └── paritest-ios.yml
```

**Örnek uygulama:** Expo SDK 58 + react-native-web, paket kimliği `com.paritest.demo`, web'de `npm run web` ile 8081'de çalışır. Hesap `qa@example.com` / `paritest123` tamamen yereldir, ağ çağrısı ve ödeme SDK'sı yoktur. RN `testID` web'de `data-testid` olur (doğrulandı).

**Örnek uygulama neden Expo + react-native-web?** Aynı kod tabanı ve aynı `testID`'lerle web, Android ve iOS'u verir. Parity demosu için ideal, README videosu da buradan çıkar.

---

## 4. Plugin manifest ve MCP konfigürasyonu

### `plugins/paritest/.claude-plugin/plugin.json`

```json
{
  "name": "paritest",
  "displayName": "Paritest",
  "version": "0.1.0",
  "description": "Multi-agent QA across web, Android and iOS with cross-platform parity diffing",
  "author": { "name": "Ayşenur Elif Abanoz", "url": "https://elifabanoz.com" },
  "repository": "https://github.com/elifabanoz/paritest",
  "license": "PolyForm-Noncommercial-1.0.0",
  "keywords": ["qa", "testing", "mobile", "playwright", "maestro", "multi-agent"],
  "userConfig": {
    "web_base_url":   { "type": "string", "title": "Web base URL", "description": "Test edilecek web uygulamasının adresi (ör. http://localhost:8081)" },
    "allowed_hosts":  { "type": "string", "multiple": true, "title": "Allowed hosts", "description": "Ajanların gidebileceği host'lar. Bunların dışındaki navigasyon engellenir", "default": ["localhost", "127.0.0.1"] },
    "android_package":{ "type": "string", "title": "Android package", "description": "ör. com.elif.petiki" },
    "ios_bundle_id":  { "type": "string", "title": "iOS bundle id", "description": "ör. com.elif.petiki" },
    "browserstack_key": { "type": "string", "title": "BrowserStack access key", "description": "Opsiyonel, bulut cihazlar için", "sensitive": true }
  }
}
```

### `plugins/paritest/.mcp.json`

```json
{
  "mcpServers": {
    "qa-core": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/servers/qa-core/dist/index.js"],
      "env": {
        "PARITEST_PROJECT_DIR": "${CLAUDE_PROJECT_DIR}",
        "PARITEST_PLUGIN_DATA": "${CLAUDE_PLUGIN_DATA}",
        "PARITEST_ALLOWED_HOSTS": "${user_config.allowed_hosts}",
        "PARITEST_WEB_DRIVER": "@playwright/mcp@0.0.86",
        "PARITEST_MOBILE_DRIVER": "@mobilenext/mobile-mcp@1.0.20",
        "MOBILEMCP_DISABLE_TELEMETRY": "1"
      }
    }
  }
}
```

- Plugin'in `.mcp.json` dosyasında **yalnızca qa-core** yer alır. Sürücü MCP'leri qa-core'un alt süreçleri olarak çalışır (§5.0). İsteyen kullanıcı Playwright MCP'yi elle denemek için ayrıca kendi ayarlarına ekleyebilir, ama runner'lar onu kullanmaz.
- Sürücü sürümleri `@latest` olmamalı, **sabitlenmeli** (pin). Sürücünün tool adları değişirse runner'lar bozulur. Pinlerin tek kaynağı `plugins/paritest/drivers.json`'dır (paket + Playwright tarayıcı revizyonları); qa-core ve `doctor` onu okur, bir test `.mcp.json` ile eşleştiğini kontrol eder.
- **Sürücü kurulumu ve başlatma:** Pinli paket ilk lease'te **tembel** olarak bir kez `${CLAUDE_PLUGIN_DATA}/drivers/<scope>__<ad>@<sürüm>/` altına `npm install` ile kurulur. Kurulum önce bir staging klasörüne yapılıp sonra yerine taşınır; yarım kalan kurulum geride bozuk klasör bırakmaz. Aynı süreçte eşzamanlı lease'ler tek kurulumu paylaşır; farklı süreçler (iki Claude Code oturumu) atomik `mkdir` kilidiyle sıralanır, terk edilmiş kilit 15 dakika sonra devralınır. Kurulu sürüm pinle eşleşmezse yeniden kurulur. Giriş dosyası paketin `package.json` → `bin` alanından çözülür ve `node <bin>` ile doğrudan başlatılır (açılış ~0.45 sn, temiz kapanış). Plugin veri klasörü yoksa ya da kurulum başarısız olursa (ör. internet yok) bu loglanır ve `npx -y <pin>` yedeğine düşülür (Windows'ta `npx.cmd`).
- **Tarayıcılar:** Profilin ihtiyaç duyduğu Playwright tarayıcısı (`chromium` + headless shell, `webkit`, `firefox`) pinli revizyonda yoksa ilk kullanımda aynı pinli sürücünün `install-browser` komutuyla, kilit altında indirilir. Kurulu sayılması için Playwright'ın `INSTALLATION_COMPLETE` işareti gerekir. Sistem tarayıcıları (`chrome`, `msedge`) indirilmez, `doctor` raporlar.
- **Kapanış:** `node` modunda önce düzgün kapatma (stdin EOF, Playwright tarayıcıyı kapatır) denenir; süreç 3 sn sonra hâlâ yaşıyorsa `taskkill /T /F` ile ağaç öldürülür. `npx` modunda `cmd.exe` stdin EOF ile kapanmadığı ve ebeveyni ölünce ağaç koptuğu için ağaç kapatmadan **önce** öldürülür. Ölmüş bir PID'ye asla `taskkill` gönderilmez (PID yeniden kullanılmış olabilir). E2E testi iki modda da release sonrası hiçbir alt sürecin yaşamadığını doğrular.
- `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}` ve `${CLAUDE_PROJECT_DIR}` plugin `.mcp.json` dosyasında `command`, `args` ve `env` içinde çözülür ve sunucu sürecine ayrıca env değişkeni olarak da verilir (doğrulandı). Stdio sunucusunun çalışma klasörü (cwd) dokümante edilmemiştir; qa-core proje klasörünü `PARITEST_PROJECT_DIR` → `CLAUDE_PROJECT_DIR` → `process.cwd()` sırasıyla çözer ve hangisini kullandığını stderr'e loglar.
- `multiple: true` olan bir `userConfig` değerinin (`allowed_hosts`) env değişkenine hangi biçimde (JSON dizisi mi, virgüllü mü) yazıldığı dokümante edilmemiştir. qa-core ikisini de kabul eder; gerçek biçim M1'de ölçülür.
- `mobile-mcp` telemetrisi (PostHog) varsayılan olarak açıktır; `MOBILEMCP_DISABLE_TELEMETRY=1` ile kapatılır.
- Plugin'e ait MCP tool'larının adları `mcp__plugin_paritest_<server>__<tool>` biçiminde olur, ör. `mcp__plugin_paritest_qa-core__step_record` (`A-Z a-z 0-9 _ -` dışındaki karakterler `_` olur). Bu adlar ajanların `tools:` listesinde, hook matcher'larında ve izin kurallarında aynen kullanılır. `userConfig` alanlarında `type`, `title` ve `description` zorunludur.

---

## 5. qa-core MCP sunucusu

**Teknoloji:** TypeScript, `@modelcontextprotocol/sdk`, Node'un yerleşik `node:sqlite` modülü, `zod`, `yaml`, `ajv`. Dağıtım için esbuild ile tek dosyalık bir bundle commit'lenir, kullanıcı tarafında build adımı olmaz.

**Neden `node:sqlite`, `better-sqlite3` değil:** `better-sqlite3` native (`.node`) bir modüldür. Tek dosyaya bundle'lanamaz ve kullanıcının Node sürümüne ve işletim sistemine göre derlenmiş bir binary ister. `node:sqlite` Node'a gömülüdür, native bağımlılık yoktur.

- **Gereksinim:** Node `>=22.13` (`node:sqlite` bu sürümden itibaren bayraksız). `package.json` içinde `engines` ile belirtilir; `doctor` Node sürümünü kontrol eder ve eskiyse yükseltme komutu gösterir. qa-core da açılışta kontrol eder ve net bir hatayla çıkar.
- **Deneysel uyarı:** Node 22'de `node:sqlite` yüklenince `ExperimentalWarning` basılır. qa-core yalnızca bu uyarıyı (tipi `ExperimentalWarning` ve mesajı SQLite olan) susturur; diğer uyarılara dokunmaz. Bunun için modül, filtre kurulduktan sonra tembel olarak yüklenir.
- **Eşzamanlılık:** Bağlantı açılırken `journal_mode=WAL`, `busy_timeout=5000`, `foreign_keys=ON` ayarlanır. Yazma işlemleri `BEGIN IMMEDIATE` transaction'ları içinde yapılır; paralel runner'lar aynı anda yazabilir.
- **Repository katmanı:** Tool'lar SQL görmez. `db/driver.ts` küçük bir `SqlDatabase` arayüzü sunar (`exec`, `run`, `get`, `all`, `transaction`), `db/repositories.ts` bunun üstünde çalışır. SQLite sürücüsü değişirse yalnızca `driver.ts` değişir.
- **Şema sürümü:** Migration'lar `PRAGMA user_version` ile izlenir.

**Depolama:** Projenin altındaki `.paritest/` klasörü. `.gitignore`'a eklenmesi önerilir.

```
.paritest/
├── paritest.db                # SQLite
├── config.yaml                # proje ayarları (bkz. §5.3)
├── specs/*.yaml               # spec'ler burada da durabilir (git'e girmesi önerilir)
└── runs/<runId>/
    ├── evidence/<evidenceId>.{png,json,txt}
    ├── trace.jsonl            # hook'un yazdığı ham tool çağrıları
    ├── replay/{web.spec.ts, android.yaml, ios.yaml}
    └── report.{md,html,junit.xml}
```

### 5.0 Driver gateway (paralelliğin ve izlenebilirliğin temeli)

qa-core, MCP **sunucusu** olmasının yanında, sürücü MCP'lerinin **istemcisi** de olur (`@modelcontextprotocol/sdk` Client + stdio transport).

```
runner ajanı ──driver_call(leaseId, tool, args)──▶ qa-core
                                                     │  lease → alt süreç tablosu
                                                     ├─▶ playwright-mcp #1 (--isolated)  ← web lease A
                                                     ├─▶ playwright-mcp #2 (--isolated)  ← web lease B
                                                     ├─▶ mobile-mcp #1 (emulator-5554)   ← android lease
                                                     └─▶ mobile-mcp #2 (iOS sim, CI)     ← ios lease
```

- `device_lease` çağrısı ilgili sürücü alt sürecini başlatır, mobilde cihazı o sürece sabitler ve `leaseId` döner. `device_release` alt süreci kapatır. TTL dolunca qa-core alt süreci kendisi temizler.
- **`driver_tools(leaseId)`**, alt sürecin tool listesini ve şemalarını döner. Runner işe bunu okuyarak başlar, böylece sürücüdeki tool adları değişse bile prompt'lar bozulmaz.
- **`driver_call(leaseId, tool, args)`**, çağrıyı ilgili alt sürece iletir ve sonucu döner. Bunu yaparken üç şeyi kendisi yapar:
  - **İzleme:** Her çağrıyı `trace.jsonl` dosyasına `leaseId`, `specId` ve `stepId` ile kaydeder. Bu yüzden ayrı bir trace hook'una gerek kalmaz. Paralel run'larda hangi çağrının kime ait olduğu da karışmaz.
  - **Güvenlik:** Navigasyon çağrılarında hedef URL'yi `allowedHosts` listesine göre kontrol eder ve liste dışındaysa çağrıyı reddeder.
  - **Kanıt:** Ekran görüntüsü ya da snapshot döndüren çağrılarda sonucu otomatik olarak `evidence` tablosuna ekler.
- **Playwright sürücüsü (pin `@playwright/mcp@0.0.86`, doğrulandı):** Lease başına `node <bin> --isolated --headless --browser <profil> --output-dir <run>/driver/<leaseId> --snapshot-mode none --caps testing` başlatılır (yedek: `npx -y @playwright/mcp@0.0.86 …`); çalışma klasörü de lease klasörüdür. Açılış `node` ile ~0.45 sn, `npx.cmd` ile ~2–2.5 sn; boşta ~100 MB, ilk sayfadan sonra Chrome ile ~600 MB.
- **Element hedefleme:** Playwright MCP'nin `target` argümanı snapshot ref'inin (`e7`) yanında doğrudan locator da kabul eder. Runner spec hedefini önceliğe göre çevirir: `testId` → `getByTestId('…')`, `accessibilityLabel` → `getByLabel('…')`, `role+name` → `getByRole('…', { name })`, `text` → `getByText('…')`. Snapshot `data-testid` göstermez; bekleme ve okuma `browser_evaluate` ile yapılır.
- **Kanıt ve context maliyeti:** `browser_take_screenshot` görüntüyü base64 döndürür; gateway onu kanıt olarak kaydeder ve runner'a görüntü yerine kısa bir not döner (runner görsel karar vermez, görüntüyü oracle kanıttan okur). `filename` argümanı silinir, çünkü verilirse görüntü yanıtta gelmez.
- **Tarayıcı kanalları:** `web` / `web:desktop-chrome` kurulu Google Chrome'u kullanır; `web:pixel-chrome` Playwright Chromium'u, `web:iphone-webkit` Playwright WebKit'i kullanır ve bunlar ilk kullanımda indirilir (WebKit ~63 MB).
- **Ek savunma (kullanılmıyor):** `--allowed-origins` uygulamanın üçüncü taraf kaynaklarını da (CDN, font) engellediği ve kendi yardım metninde "güvenlik sınırı değildir" dendiği için kullanılmaz; host guard gateway'dedir. Tıklama sonrası dış hosta yönlendirme bu guard'a takılmaz; M2'de `browser_tabs`/URL kontrolüyle ele alınacak.
- **Cihaz sabitleme:** Pinlenen `mobile-mcp@1.0.20` sürümünde cihaz global bir durum değildir; her tool çağrısı zorunlu bir `device` parametresi alır. Gateway bu parametreyi lease'in `deviceId`'si ile **üzerine yazar**, böylece runner yanlışlıkla başka bir cihazı süremez. Lease başına ayrı süreç yine de korunur (izolasyon, çökme sınırı, trace eşlemesi).
- **Karşılığı:** Runner, sürücü tool'larını tipli MCP tool'ları olarak değil, genel bir `driver_call` üzerinden kullanır. Bu bir miktar ergonomi kaybıdır. `driver_tools` çıktısı ve `platform-quirks` skill'indeki "sık kullanılan çağrılar" tablosu bunu telafi eder.

### 5.1 Veri modeli (SQLite)

| Tablo | Alanlar (özet) |
|---|---|
| `specs` | id, title, version, hash (kanonik JSON'un sha256'sı; biçim ve anahtar sırası değişse de aynı kalır), yaml, platforms, tags, updated_at |
| `runs` | id, created_at, mode (`agentic` / `replay` / `explore`), status (`created` / `running` / `finished` / `error`), spec_ids, platforms, finished_at |
| `leases` | id, device_id, platform, run_id, acquired_at, expires_at, released_at. **Mutex DB seviyesinde:** `released_at IS NULL` olan satırlarda `device_id` üzerinde kısmi unique index |
| `targets` | run_id, spec_id, platform, device_id, status (`queued` / `running` / `completed` / `blocked` / `error`) |
| `steps` | run_id, spec_id, platform, step_id, attempt, action, status, started_at, duration_ms, note |
| `evidence` | id, run_id, spec_id, platform, step_id, kind (`screenshot` / `a11y_tree` / `console` / `network` / `logcat` / `video` / `observation`), path, sha256, meta |
| `observations` | run_id, spec_id, platform, step_id, key, raw_value, normalized_value, evidence_id |
| `verdicts` | run_id, spec_id, platform, assertion_id, verdict (`pass` / `fail` / `inconclusive`), confidence, reasoning, evidence_ids. **`CHECK (json_array_length(evidence_ids) > 0)`**: kanıtsız verdict DB seviyesinde de yazılamaz |
| `diffs` | run_id, spec_id, key, values_by_platform (json), kind, expected (bool), analyst_note |
| `findings` | id, run_id, category, severity, title, body_md, linked_verdicts, linked_diffs |
| `flake_history` | spec_id, platform, step_id, run_id, outcome |

### 5.2 Tool listesi

**Spec**
- `spec_list(tags?)`, `spec_get(id)`
- `spec_validate(yaml)`: JSON Schema ve anlam kontrolleri (step id'leri benzersiz mi, `observe` anahtarları parity'de kullanılıyor mu).
- `spec_save(yaml | path)`: önce doğrular, sonra versiyonlar. Aynı içerik `unchanged` döner; içerik değiştiyse `version` artırılmak zorundadır, geçmiş `spec_versions` tablosunda tutulur. `path` yalnızca proje klasörünün içinden okunur. `spec_validate` de `path` kabul eder.

**Run ve cihaz**
- `run_create(specIds, platforms, mode = agentic)` → `{ runId, runDir, targets[], skipped[] }`: spec'in desteklediği her (spec × platform) için `queued` bir target açar. Spec'te çıplak `web` yazıyorsa `web:*` profillerini kapsar. Desteklenmeyen kombinasyonlar `skipped` içinde döner, hiç target yoksa ya da bilinmeyen bir spec id'si varsa hata verir. `runId` zamana göre sıralanır: `run_YYYYMMDD-HHMMSS_xxxxxx`.
- `device_list(platform?)`: adb cihaz ve emülatörleri, Playwright tarayıcıları, (macOS'ta) simctl listesi.
- `device_lease(runId, platform, deviceId?, ttlSec)` / `device_release(leaseId)`: **mutex.** Aynı emülatörü iki ajan aynı anda süremez. Kiralama, o lease'e özel sürücü alt sürecini de başlatır (§5.0).
- `driver_tools(leaseId)`, `driver_call(leaseId, tool, args, { specId, stepId })`: sürücü gateway'i.
- `run_status(runId)`, `run_finish(runId)`

**Kayıt (runner'lar kullanır)**
- `step_record(runId, specId, platform, stepId, action, status, note, evidenceIds[])`: `done` en az bir kanıt ister; kanıtlar aynı target'a ait olmalıdır. Deneme numarası otomatik artar. Target durumu her adımın son denemesinden türetilir (`on_fail: stop` olan bir adım `blocked`/`error` ise target da öyle; hepsi `done`/`skipped` ise `completed`).
- `evidence_attach(runId, specId, platform, stepId, kind, path | inlineText)`: dosyayı run klasörüne kopyalar, hash'ler ve `evidenceId` döner. `path` yalnızca proje klasörünün içinden kabul edilir.
- `observe(runId, specId, platform, stepId, key, rawValue, evidenceId)`: spec'in `observe` alanındaki değerleri kaydeder ve normalize eder (fiyat, tarih, boşluk, büyük/küçük harf, yerel ayar).

**Karar (oracle ve analist kullanır)** — M3'te uygulandı
- `evidence_list(runId, specId, platform, stepIds?)`: oracle'ın tek bilgi kaynağı. Adım durumları, gözlemler ve kanıtlar (metin kanıtı satır içi, ekran görüntüsü mutlak yol ile) döner; **runner notları bilerek verilmez**.
- `verdict_set(..., verdict, confidence, reasoning, evidenceIds[])`: **`evidenceIds` boşsa reddedilir.** Kanıtsız `pass` verilemez. Kanıtların aynı target'a ait olması ve en az birinin assertion'ın `evidence_from` adımlarından gelmesi zorunludur. Aynı assertion yeniden değerlendirilirse karar güncellenir.
- `parity_diff(runId, specId?)`: adımları step id'ye göre hizalar, normalize edilmiş observation ve adım durumu farklarını çıkarır, spec'teki `expected_differences` kurallarını uygular. Kurallar: `may_differ`, `may_be_absent`, `same_currency`, `same_currency_and_tier` (para birimi ve dönem aynı, tutar farklı olabilir), `case_insensitive`, `whitespace_insensitive`. Kuralın `platforms` kapsamı dışındaki platformlar kendi aralarında aynı olmalıdır; çıplak `web` bütün web profillerini kapsar. Farklar deterministik id'lerle (`df_` + hash(run, spec, key)) saklanır; yeniden hesaplamada analist notları korunur, kaybolan farklar silinir. Her fark rapor için tek cümlelik bir açıklama taşır.
- `diff_annotate(diffId, expected, note)`: analistin kararı spec kuralını o fark için geçersiz kılar.
- **Gözlem tipi `visibility`** (M3): `visible` / `clipped` (çizilmiş ama sayfa genişliğine sığmıyor) / `hidden` / `absent`. `presence` yalnızca var/yok'a bakar; mobilde taşan bir kontrolü `visibility` yakalar.

**Triage, flake, rapor, export, import**
- `flake_score(specId, platform, stepId?)`
- `finding_create(...)`
- `report_render(runId, format: md | html)` (junit M4'te): **html** tek dosyadır; ekran görüntüleri gömülüdür. Satırlar adımlar, sütunlar platformlar, hücreler o adımın `after` ekran görüntüsü (dikey telefon görüntüleri üstten kırpılır, tıklayınca tamamı açılır). Gerçek bir farkın olduğu hücre kırmızı çerçeve ve tek cümlelik açıklama alır. Çerçeve, değeri **bozulmuş** platformlara gider (absent < hidden < clipped < değer): hata çoğunluktaysa da (iki telefonda taşan buton) doğru hücreler işaretlenir; saf değer farkında azınlık işaretlenir. Uygulamadan gelen her metin HTML-escape edilir.
- `replay_export(runId, specId, platform)`: `trace.jsonl` ve spec'ten Playwright `.spec.ts` ya da Maestro `.yaml` üretir.
- `run_import(runId, platform, reportPath, format: maestro | junit | playwright-json)`: **CI'da koşan iOS (veya başka platform) sonuçlarını aynı run'a ekler.** iOS'un parity diff'e girebilmesinin yolu budur.

### 5.3 Proje konfigürasyonu: `.paritest/config.yaml`

```yaml
app:
  web:     { baseUrl: "http://localhost:8081" }
  android: { package: "com.elif.demo", launchActivity: ".MainActivity" }
  ios:     { bundleId: "com.elif.demo" }
testability:
  selectorPriority: [testId, accessibilityLabel, role+name, text]   # text en son çare
  testIdConvention: "kebab-case; RN testID → iOS accessibilityIdentifier / Android resource-id / web data-testid"
safety:
  allowedHosts: ["localhost", "127.0.0.1", "staging.example.com"]
  forbidRealPayments: true
budgets:
  runnerMaxTurns: 80
  maxAgentsPerRun: 30
```

---

## 6. Test spec DSL'i

Spec **niyet seviyesinde** yazılır: "Premium'a geç butonuna dokun". Hedef için ipuçları (`testId`, metin) verilir, platforma özel notlar `platform_overrides` altına gider. Step id'leri üç platformda da aynıdır ve parity hizalaması bu id'lerle yapılır.

```yaml
id: paywall-monthly-purchase
title: Aylık abonelik satın alma
version: 1
platforms: [web, android, ios]
tags: [subscription, smoke]

preconditions:
  fresh_install: true
  user: { kind: new, email: "qa+{{run_id}}@example.com" }   # her run'a izole kullanıcı
  setup_api:                                                # opsiyonel: backend'i hazırlayan çağrılar
    - { method: POST, url: "{{web.baseUrl}}/__test__/reset", body: { email: "{{user.email}}" } }

steps:
  - id: open-paywall
    intent: "Ana ekrandaki 'Premium'a geç' butonuna dokun"
    target: { testId: "upgrade-button", text: "Premium'a geç" }
    expect:
      - visible: { testId: "paywall" }
        timeout_ms: 8000

  - id: read-plans
    intent: "Paywall'daki plan bilgilerini oku"
    observe:
      monthly_price:  { testId: "plan-monthly-price", type: price }
      trial_text:     { testId: "plan-monthly-trial", type: text }
      restore_button: { testId: "restore-purchases", type: presence }

  - id: purchase
    intent: "Aylık planı seç ve satın almayı tamamla"
    target: { testId: "plan-monthly" }
    platform_overrides:
      ios:     { note: "StoreKit sandbox onay sayfası çıkar; Subscribe/Onayla'ya bas" }
      android: { note: "Google Play test ödeme diyaloğu; lisans test kullanıcısı gerekli" }
      web:     { note: "Ödeme sağlayıcısının test modu ve yayımlanmış test kartı" }
    expect:
      - visible: { testId: "premium-badge" }
        timeout_ms: 20000
    on_fail: stop            # stop | continue

assertions:
  - id: entitlement-active
    check: "Satın alma sonrası premium özellik ekranı açılabiliyor"
    evidence_from: [purchase]

parity:
  compare: [monthly_price, trial_text, restore_button, status]
  expected_differences:
    - key: monthly_price
      rule: same_currency_and_tier     # mağaza fiyatı değişebilir, para birimi ve kademe aynı olmalı
      reason: "Store fiyatları ülkeye/platforma göre farklılaşabilir"
    - key: restore_button
      platforms: [web]
      rule: may_be_absent
      reason: "Web'de restore akışı hesap üzerinden"
```

Şema `schema/spec.schema.json` dosyasında tutulur, `spec-authoring` skill'i ona referans verir. `examples/specs/` altında en az üç örnek olmalı: login, onboarding, paywall.

---

## 7. Ajanlar

Plugin ajanlarında desteklenen frontmatter alanları: `name`, `description`, `model`, `effort`, `maxTurns`, `autoCompactWindow`, `tools`, `disallowedTools`, `skills`, `memory`, `background`, `omitClaudeMd`, `isolation`, `color`. **`hooks`, `mcpServers`, `permissionMode` ve `initialPrompt` plugin ajanlarında yok sayılır.** Bunlar plugin seviyesinde tanımlanmalı.

- **Adlandırma:** Alt klasörler desteklenir ve klasör adı namespace'e girer: `agents/runners/android.md` → `paritest:runners:android`. Frontmatter'daki `name` yalnızca son segmenti belirler ve `:` içeremez. Dokümanlardan biri `name`'i zorunlu sayar, diğeri dosya adına düşer; bu yüzden her ajan dosyasında `name` açıkça yazılır.
- **`tools:` ve joker karakter:** `mcp__<server>__*` biçimi desteklenir (ör. `mcp__plugin_paritest_qa-core__*`). Yine de en az yetki ilkesi için ajanlarda tool'lar tek tek listelenir.

| Ajan | Model | Görev | Erişebildiği araçlar | Çıktı (schema) |
|---|---|---|---|---|
| `planner` | opus | Özellik tarifi, PRD, ekran ya da kaynak koddan spec yazar. Repo'daki `testID`'leri ve route'ları tarar. | Read, Grep, Glob, `spec_validate`, `spec_save`, `spec_list` | `{ specIds[] }` |
| `coordinator` | haiku | Kayıt işleri: run açma, cihaz kiralama ve iade, rapor üretme. | qa-core: `run_*`, `device_*`, `report_render`, `replay_export` | `{ runId, leases[] }` |
| `runners:web` | sonnet | Tek bir spec'i tek bir tarayıcıda koşar, her adımı ve kanıtı kaydeder. | qa-core: `driver_tools`, `driver_call`, `spec_get`, `step_record`, `evidence_attach`, `observe` | `{ status, stepsRecorded, blockers[] }` |
| `runners:android` | sonnet | Aynı işi emülatör veya cihaz üzerinde yapar (gateway arkasında mobile-mcp). | aynı qa-core araçları | aynı |
| `runners:ios` | sonnet | Aynı işi iOS simülatöründe yapar (yalnızca macOS'ta veya CI'da). | aynı qa-core araçları | aynı |
| `oracle` | opus | Assertion'ları **yalnızca kanıta bakarak** değerlendirir. Ekran görüntülerini Read ile açar. | Read, `spec_get`, `evidence` okuma, `verdict_set` | `{ verdicts[] }` |
| `parity-analyst` | opus | `parity_diff` çıktısında gerçek hata ile beklenen farkı ayırır. | `parity_diff`, `diff_annotate`, Read | `{ realDiffs[], expectedDiffs[] }` |
| `triage` | opus | Hatayı sınıflandırır: ürün hatası, test hatası, ortam sorunu ya da flaky. Gerekirse replay ile yeniden koşturur ve hata raporu yazar. | qa-core okuma, `flake_score`, `finding_create`, Bash (replay için) | `{ category, severity, reproSteps, bugReportMd }` |
| `healer` | sonnet | Selector ya da akış değiştiği için kırılan spec'e **yama önerir**, kendisi uygulamaz. | `spec_get`, `spec_validate`, Read | `{ patch (unified diff), rationale }` |

### Kesin kurallar (her ajanın prompt'unda yer alır)

- **Runner verdict vermez.** Yalnızca "adımı uygulayabildim / uygulayamadım" bilgisini kaydeder. Her eylemden önce ve sonra ekran görüntüsü ile a11y tree kanıtı ekler.
- Bir adım 3 denemede yapılamazsa `blocked` olarak kaydedilir, spec'in `on_fail` kuralına göre durulur ya da devam edilir.
- **Oracle, runner'ın anlatımını görmez.** Önüne yalnızca spec, assertion'lar ve evidence id'leri gelir. Kanıt yetersizse cevap `inconclusive` olur, tahminle `pass` verilmez.
- Hiçbir ajan `allowedHosts` dışına çıkmaz, gerçek ödeme yapmaz, yalnızca sandbox ve test modunu kullanır.
- Sistem diyalogları (izinler, bildirim izni, iOS alert'leri) `platform-quirks` skill'indeki tabloya göre ele alınır.

### Örnek ajan dosyası: `agents/runners/android.md`

```markdown
---
name: android
description: Executes exactly one paritest spec on a leased Android device via mobile-mcp and records every step, observation and piece of evidence in qa-core. Never judges pass/fail. Use only inside paritest runs.
model: sonnet
maxTurns: 80
skills: [platform-quirks, spec-authoring]
tools: Read, mcp__plugin_paritest_qa-core__spec_get, mcp__plugin_paritest_qa-core__driver_tools, mcp__plugin_paritest_qa-core__driver_call, mcp__plugin_paritest_qa-core__step_record, mcp__plugin_paritest_qa-core__evidence_attach, mcp__plugin_paritest_qa-core__observe
---
You are the Android runner for paritest. Input: runId, specId, leaseId.
0. driver_tools(leaseId) — learn the exact driver tool names and schemas for this lease.
1. spec_get(specId). Launch the app via driver_call (fresh install if preconditions say so).
2. For each step, in order:
   - capture screenshot + accessibility tree via driver_call (auto-attached as evidence, kind=before)
   - resolve the target with selector priority testId > accessibilityLabel > role+name > text
   - perform the action via driver_call(..., { specId, stepId }); capture evidence (kind=after);
     for every `observe` key call observe(...)
   - step_record(status=done|blocked|error, evidenceIds=[...])
3. Do NOT decide whether assertions pass. Do NOT summarise screenshots as "looks correct".
4. Return JSON: { status, stepsRecorded, blockers[] }.
```

Runner'lar yalnızca qa-core tool'larını gördüğü için `tools:` listesi kısa ve sabit kalır, joker karakter gerekmez.

> **Doğrulanmadı:** Bir plugin ajanının `skills:` listesinde aynı plugin'in skill'ine düz adla mı (`platform-quirks`) yoksa namespace'li adla mı (`paritest:platform-quirks`) başvurulacağı dokümante edilmemiştir; bulunamayan skill sessizce atlanıp debug log'a yazılır. M1'de debug log ile denenip buraya işlenecek. O zamana kadar ajan dosyalarında `skills:` alanı kullanılmıyor.

---

## 8. Orkestrasyon: workflows

Workflow'lar, plugin'in `workflows/` klasöründeki JS script'leridir (plugin formatı bu klasörü destekler; `plugin.json`'daki `workflows` alanı varsayılan taramanın yerini alır). `meta.name` değeri `run` olan script `/paritest:run` olarak çalışır. `agent()`, `pipeline()`, `parallel()`, `phase()`, `log()`, `workflow()` fonksiyonları ve `args`, `budget` global'leri kullanılabilir.

**`agent(prompt, opts)` seçenekleri (doğrulandı):** `label`, `phase`, `schema`, `model`, `effort`, `isolation: 'worktree'`, `agentType`. Plugin ajanı `agentType: 'paritest:runners:web'` ile seçilir (Agent tool'uyla aynı kayıt). `schema` verilirse dönüş doğrulanmış bir nesnedir; ajan atlanır ya da ölürse `null` döner. `pipeline(items, ...stages)` stage'leri `(prevResult, originalItem, index)` alır, async fonksiyon kabul eder ve aşamalar arasında bariyer yoktur. Pipeline içinde global `phase()` yerine `opts.phase` kullanılır.

Bilinmesi gereken kısıtlar:

- Çalışma sırasında kullanıcıdan girdi alınamaz.
- Script düz JavaScript'tir (TypeScript değil). Dosya sistemine, shell'e ve Node.js API'lerine erişemez. Bu işleri ajanlar yapar.
- `Date.now()`, `Math.random()` ve argümansız `new Date()` hata fırlatır (resume'u bozarlar).
- `meta` saf bir literal olmalıdır; `meta.phases` başlıkları `phase()` çağrılarıyla birebir eşleşir.
- Eşzamanlı ajan sayısı `min(16, CPU sayısı - 2)` ile sınırlıdır, fazlası kuyrukta bekler. Workflow başına en fazla 1000 ajan, `parallel()`/`pipeline()` başına en fazla 4096 öğe.
- İzin kuralı olarak `Workflow` (hepsi) ve `Workflow(<name>)` dokümante edilmiştir. Plugin workflow'ları için namespace'li biçim **çalışıyor** (M2'de doğrulandı): `/paritest:qa` skill'inin `allowed-tools` alanındaki `Workflow(paritest:run)`, `claude -p` oturumunda `Workflow({ name: "paritest:run" })` çağrısına izin penceresi ya da red olmadan izin verdi.

Bu yüzden zaman damgası ya da id gibi değerler ya `args` üzerinden gelir ya da qa-core'dan (coordinator ajanı aracılığıyla) alınır.

### `workflows/run.js` — v0.1'de uygulanan biçim (M2)

v0.1'de oracle, parity ve triage henüz olmadığı için workflow üç fazdır: **Setup → Execute → Report**. Argümanlar: `{ specs: [yol | id], platforms?: [...], baseUrl, maxParallel? }`.

- **Setup** (`paritest:coordinator`): spec'leri kaydeder, run'ı açar ve **her target (spec × platform) için ayrı bir lease** alır. Her spec temiz, izole bir tarayıcıda başlar.
- **Execute** (`paritest:runners:web`): her lease için bir runner. Target'lar paralel koşar ama aynı anda en fazla `maxParallel` (varsayılan 4) tanesi; ölçüme göre her tarayıcı ~0.3–0.65 GB tutuyor (PLAN §3.7). Script, bariyersiz küçük bir `mapLimit` ile bunu sınırlar. Ölen ya da `null` dönen runner `error` olarak işaretlenir, hata yakalanır ve akış devam eder.
- **Report** (`paritest:coordinator`): her zaman çalışır. Lease'leri bırakır, `run_finish` çağırır (bu da run'da açık kalan her lease'i kapatır, yani çöken bir runner tarayıcı bırakmaz) ve md raporu üretir.
- Script'in mantığı sahte `agent()`, `phase()` ve `log()` ile birim testinde koşturulur (`test/workflow-run.test.ts`): akış sırası, eşzamanlılık sınırı, runner hatasında raporun yine üretilmesi, hatalı argümanlar.

Aşağıdaki iskelet hedef biçimdir; Verify, Parity ve Triage fazları M3–M4'te eklenecek.

### `workflows/run.js` (hedef iskelet)


```javascript
export const meta = {
  name: 'run',
  description: 'Run paritest specs on web/Android/iOS in parallel, verify with an independent oracle, diff across platforms, triage failures, render a report',
  phases: [
    { title: 'Plan' }, { title: 'Setup' }, { title: 'Execute' }, { title: 'Verify' },
    { title: 'Parity' }, { title: 'Triage' }, { title: 'Report' },
  ],
}

const platforms = args?.platforms ?? ['web', 'android']
const A = (t) => `paritest:${t}`

const runnerSchema = { type: 'object', required: ['status', 'stepsRecorded'],
  properties: { status: { enum: ['completed', 'blocked', 'error'] }, stepsRecorded: { type: 'integer' }, blockers: { type: 'array', items: { type: 'string' } } } }

// 1) PLAN
phase('Plan')
let specIds = args?.specs
if (!specIds?.length) {
  const plan = await agent(`Write paritest specs for this feature and save them via qa-core: ${args.feature}`, {
    agentType: A('planner'),
    schema: { type: 'object', required: ['specIds'], properties: { specIds: { type: 'array', items: { type: 'string' } } } },
  })
  specIds = plan.specIds
}

// 2) SETUP
phase('Setup')
const setup = await agent(
  `Create a run (mode=agentic) for specs ${JSON.stringify(specIds)} on ${platforms.join(',')}. Lease one device per platform. Return runId and leases.`,
  { agentType: A('coordinator'), schema: { type: 'object', required: ['runId', 'leases'], properties: {
      runId: { type: 'string' },
      leases: { type: 'array', items: { type: 'object', required: ['leaseId', 'platform', 'deviceId'],
        properties: { leaseId: { type: 'string' }, platform: { type: 'string' }, deviceId: { type: 'string' } } } } } } })

try {
  // 3) EXECUTE: platformlar paralel; aynı cihazda spec'ler sıralı (lease mutex'i)
  phase('Execute')
  await pipeline(setup.leases, async (lease) => {
    const out = []
    for (const specId of specIds) {
      out.push(await agent(
        `runId=${setup.runId} specId=${specId} leaseId=${lease.leaseId}. Execute the spec through driver_call and record everything in qa-core.`,
        { agentType: A(`runners:${lease.platform}`), label: `${lease.platform}:${specId}`, phase: 'Execute', schema: runnerSchema }))
    }
    return out
  })

  // 4) VERIFY: her (spec × platform) için bağımsız oracle
  phase('Verify')
  const pairs = specIds.flatMap(s => setup.leases.map(l => ({ specId: s, platform: l.platform })))
  await pipeline(pairs, p => agent(
    `runId=${setup.runId} specId=${p.specId} platform=${p.platform}. Judge every assertion strictly from evidence; set verdicts via verdict_set.`,
    { agentType: A('oracle'), label: `verify ${p.platform}:${p.specId}`, phase: 'Verify',
      schema: { type: 'object', required: ['verdicts'], properties: { verdicts: { type: 'array' } } } }))

  // 5) PARITY (en az 2 platform varsa)
  phase('Parity')
  if (setup.leases.length > 1) {
    await pipeline(specIds, s => agent(
      `runId=${setup.runId} specId=${s}. Call parity_diff, separate real defects from expected platform differences, annotate each diff.`,
      { agentType: A('parity-analyst'), label: `parity ${s}`, phase: 'Parity' }))
  }

  // 6) TRIAGE: yalnızca fail / blocked / gerçek diff olanlar
  phase('Triage')
  const failures = await agent(`runId=${setup.runId}. List failing verdicts, blocked targets and real diffs as JSON.`,
    { agentType: A('coordinator'), schema: { type: 'object', required: ['items'], properties: { items: { type: 'array' } } } })
  await pipeline(failures.items, f => agent(
    `runId=${setup.runId}. Triage this item: ${JSON.stringify(f)}. If plausibly flaky, re-run the exported replay once before deciding. Create a finding.`,
    { agentType: A('triage'), label: `triage ${f.id ?? ''}`, phase: 'Triage' }))
} finally {
  // 7) REPORT + cihaz iadesi: hata olsa da çalışır
  phase('Report')
  const rep = await agent(
    `runId=${setup.runId}. Export replays for every completed target, render report (md, html, junit), release leases ${JSON.stringify(setup.leases.map(l => l.leaseId))}. Return report paths and a 5-line summary.`,
    { agentType: A('coordinator') })
  log(rep)
}
```

### Diğer workflow'lar

- **`explore.js` (keşif amaçlı hata avı):** Farklı personalarla N ajan çalıştırır: yeni kullanıcı, uç değer girişi yapan kullanıcı, çevrimdışı ya da yavaş ağ, erişilebilirlik odaklı (TalkBack/VoiceOver etiketleri), "hızlı ve hırçın" kullanıcı (çift dokunma, geri tuşu spam'i). Her bulgu, **bulguyu görmemiş ayrı bir ajan** tarafından yeniden üretilmeye çalışılır. Yalnızca yeniden üretilebilenler rapora girer. Yeniden üretilen bulgulardan planner'a spec taslağı yazdırılır.
- **`regress.js` (ucuz, LLM'siz regresyon):** Tek bir ajan dışa aktarılmış replay'leri Bash ile koşar (`npx playwright test`, `maestro test`) ve sonuçları `run_import` ile içeri alır. LLM yalnızca kırılan testler için devreye girer: triage ve healer. CI'da varsayılan mod bu olmalı.

### Workflow'suz yedek yol

`/paritest:qa` önce `Workflow` tool'unu `name: "paritest:run"` ile dener; tool yoksa ya da çağrı reddedilirse aynı fazları kendisi yürütür: lease'leri alır, runner alt ajanlarını tek mesajda paralel başlatır (en fazla 4) ve sonunda her durumda release, `run_finish` ve `report_render` çağırır.


Dynamic workflows açık olmayan kullanıcılar için `/paritest:qa` skill'i aynı fazları subagent'larla sırayla yürütür. Workflow varsa paralel ve hızlı, yoksa sıralı ama çalışır.

### Demo (`/paritest:demo`)

Marketplace kurulumunda yalnızca `plugins/paritest` kopyalandığı için demo uygulama plugin'in içinde gelir: `demo/web` (Expo statik web export'u, ~420 KB) ve `demo/specs` (`examples/specs`'in kopyası; bir test aynı olduklarını doğrular). `tools/build-demo.mjs` (repo kökünde, plugin'e girmez) ikisini yeniden üretir. `scripts/serve-demo.mjs` bağımlılıksız, yalnızca `127.0.0.1`'e bağlanan, klasör dışına çıkmayan ve 30 dakika sonra kendini kapatan bir SPA sunucusudur. qa-core spec dosyası okurken proje klasörünün yanında yalnızca `<plugin>/demo/specs` klasörünü kabul eder (`PARITEST_PLUGIN_ROOT`).

Demo uygulamada üç bilinçli hata vardır (WebKit'te `"2026-12-06 09:00:00 UTC"` biçimli tarihin "Invalid Date" olması, 400 px kırılım noktasıyla iPhone'da kaybolan yıllık fiyat, telefonlarda ekrandan taşan Restore butonu) ve spec'te beklenen olarak bildirilmiş iki fark (yalnızca masaüstü banner'ı, "Click/Tap" ipucu).

### Skill'ler (giriş noktaları)

- `/paritest:qa`: Kullanıcıyla konuşan giriş noktası. Ne istendiğine göre (`run`, `explore`, `regress`) ilgili workflow'u başlatır.
- `/paritest:doctor`: Ortamı kontrol eder: node, adb, emülatör, Playwright tarayıcıları, Maestro, Expo; macOS'taysa Xcode ve simctl. Eksikleri kurulum komutlarıyla birlikte listeler. Pinlenmiş sürücü MCP'lerinin başlayıp tool listesi verebildiğini test eder.
- `spec-authoring`, `platform-quirks`, `subscription-testing`: Ajanların `skills:` alanıyla yüklediği referans skill'ler.

---

## 9. Hooks

`hooks/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs", "--quiet"] } ] }
    ],
    "PostToolUse": [
      { "matcher": "mcp__plugin_paritest_qa-core__verdict_set",
        "hooks": [ { "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/scripts/notify-fail.mjs"] } ] }
    ]
  }
}
```

- **`doctor.mjs --quiet`:** Yalnızca eksik bir şey varsa tek satırlık uyarı basar.
- **`notify-fail.mjs`** (opsiyonel): `fail` verdict'lerinde terminale kısa bir bildirim düşer.
- **İzleme ve host guard hook olarak yazılmaz, driver gateway'in içinde yapılır (§5.0).** Hook'larla yapılsaydı, paralel çalışan runner'ların çağrılarını doğru run'a eşlemek için tek bir `active-run` dosyasına güvenmek gerekirdi ve iki run aynı anda koşunca kayıtlar karışırdı.
- Hook'ların komut ve argümanlarında `${user_config.*}` yalnızca exec form'da (`args`) kullanılabilir. Shell form'da kullanılamaz, kullanılırsa hook hata verip çalışmaz. Hook süreçleri değerleri ayrıca `CLAUDE_PLUGIN_OPTION_<KEY>` env değişkeninden okuyabilir.
- **Windows:** Exec form'da `command` gerçek bir çalıştırılabilir dosyaya (`.exe`) çözülmelidir; `npx`/`.cmd` shim'leri shell olmadan başlatılamaz. Bu yüzden hook'lar her zaman `"command": "node"` ve doğrudan script yolu kullanır.

---

## 10. Platform stratejisi

| Platform | Yerelde (macOS gerekmez) | CI | Not |
|---|---|---|---|
| Web | Playwright, profiller: `web:desktop-chrome`, `web:iphone-webkit`, `web:pixel-chrome` | ubuntu runner, `npx playwright test` | Sıfır kurulum. WebKit ile iPhone emülasyonu gerçek iOS Safari değildir, ona yakın bir yaklaşımdır |
| Android | mobile-mcp + emülatör veya USB cihaz (adb) | ubuntu runner + `reactivecircus/android-emulator-runner` + Maestro | Expo için development build ya da APK |
| iOS | **Yok** (Xcode yalnızca macOS'ta çalışıyor) | **macOS runner + simülatör + Maestro**. Sonuçlar `run_import` ile run'a eklenir | İleride bulut gerçek cihaz (BrowserStack/LambdaTest, Appium) adaptörü eklenebilir |

### iOS akışı, iki aşamada

1. **Replay modu (MVP):** Web ve Android'de doğrulanmış spec ve trace'ten `replay_export` ile Maestro YAML üretilir. `paritest-ios.yml` workflow'u macOS runner'da simülatörü açar, uygulamanın simülatör build'ini kurar, `maestro test` çalıştırır, rapor ve ekran görüntülerini artifact olarak yükler. Yerelde `/paritest:regress --import-ci <artifact>` komutu sonuçları aynı run'a ekler ve iOS da parity diff'e girer.
2. **Ajan modu (sonra):** macOS runner'da Claude Code headless (`claude -p`) çalıştırılır, plugin kurulur ve `runners:ios` ajanı simülatörde mobile-mcp ile koşar. Gereksinimler: `ANTHROPIC_API_KEY` secret'ı ve izin kurallarında `Workflow` ile plugin MCP tool'larının izinli olması (`-p` modunda onay penceresi çıkmaz). Maliyet ve süre limitleri konmalı.

macOS runner dakikaları public repoda ücretsiz, private repoda pahalı. Bu yüzden iOS job'ı yalnızca `main` dalında ve etiketli PR'larda çalışsın.

---

## 11. Güvenilirlik (flakiness) mimarisi

- **Bekleme koşulları açık yazılır.** `expect.visible` ve `timeout_ms` kullanılır, `sleep` yasaktır.
- **Selector önceliği:** testId > accessibilityLabel > role+name > text. Bir uygulamanın test edilebilir sayılması için `testID` konvansiyonu gerekir, örnek uygulama bunu gösterir.
- **Yeniden koşma politikası:** Hata alınınca deterministik replay ile bir kez daha koşulur. Bu sefer geçerse `flaky` işaretlenir ve `flake_history`'ye yazılır. İki kez geçemezse triage'a gider.
- **İzolasyon:** Her run kendine özgü bir test kullanıcısıyla çalışır (`qa+{{run_id}}@…`) ve `setup_api` ile durum sıfırlanır. Her runner'ın kendi cihaz kiralaması (lease) vardır.
- **Kanıt zorunluluğu:** `verdict_set` kanıtsız çağrılamaz. Rapordaki her `fail` satırı ekran görüntüsüne link verir.
- **Hassas veri maskeleme:** network ve console kanıtlarında token, cookie ve `Authorization` başlıkları qa-core tarafından maskelenir.

---

## 12. Abonelik testi paketi (`subscription-testing` skill'i)

- **Hazır spec şablonları:** paywall görüntüleme, aylık ve yıllık satın alma, deneme süresi başlatma, restore, iptal sonrası erişim, yeniden yükleme sonrası entitlement.
- **Platform sandbox rehberi:** Google Play lisans test kullanıcıları ve test kartları, iOS StoreKit sandbox ile StoreKit configuration dosyası, web'de ödeme sağlayıcısının test modu, RevenueCat kullanılıyorsa test store ve sandbox ayrımı.
- **Hazır parity kontrolleri:** fiyat ve para birimi, deneme metni, restore butonunun varlığı, plan sırası, yasal link'ler (gizlilik ve kullanım şartları).
- **Yasaklar:** Ajan gerçek ödeme yöntemine dokunmaz, yalnızca sandbox ve test modunda çalışır.

---

## 13. Maliyet kontrolü

- **Oracle kanıtı seçerek okur.** Önce a11y tree ve observation metinlerine bakar. Ekran görüntüsünü yalnızca assertion'ın `evidence_from` alanındaki adımlar için ve metin yetersiz kaldığında açar. En pahalı kalem görsel okuma olduğu için bu kural önemli.
- Runner'lar `sonnet` ve `maxTurns` limitiyle çalışır. Karar veren ajanlar (oracle, parity, triage) `opus`, coordinator `haiku` kullanır.
- CI'da varsayılan `regress` modu. Agentic mod yalnızca yeni spec ilk kez çalışırken ya da replay kırıldığında devreye girer.
- Workflow boyut yönergesi `medium` önerilir. Run başına ajan sayısı `budgets.maxAgentsPerRun` ile sınırlanır, coordinator bunu uygular.
- Uzun koşular sırasında izin penceresi çıkmaması için README'de önerilen allow kuralları verilir: plugin'in MCP tool'ları (`mcp__plugin_paritest_qa-core__*`) ve workflow izni `Workflow(paritest:run)` (doğrulandı, bkz. §8).

---
