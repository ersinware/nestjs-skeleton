# Deployment Preparation Plan — nestjs-skeleton

> **Güncellik ve Yaşam Döngüsü:** Bu dosya kalıcı bir ana plandır. Plan üzerinde çalışılırken tamamlanan başlık/adımlar (`[x]`), değişen kararlar, **Yapılanlar** ve **Kalanlar** anlık olarak işlenir; plan her zaman güncel durumu yansıtmalıdır. Kullanıcı onayı olmadan silinmez.

## Kapsam

İlk AWS deployment'ından önce `nestjs-skeleton` repository'sinde tamamlanacak uygulama, container, veritabanı, telemetry, CI ve branch koruması hazırlıkları. Tüm pre-deployment iş paketleri tamamlandı.

## Kapsam Dışı

Terraform/Terragrunt, AWS/IAM/SSM kaynakları, deployment pipeline implementasyonu, canlı ortam testleri, autoscaling/failover doğrulaması, monitoring ownership, resource sizing, load test ve ileri güvenlik geliştirmeleri sonraki aşamalara bırakılır. Mevcut environment variable ve AWS SDK credential provider chain altyapısı korunur.

## Genel Ön Koşul

Repository temel CI/test altyapısı çalışır durumda olmalıdır.

**PostgreSQL çalışma sırası:** Engine ve image pin'leri → ilk Drizzle migration'ı ve statik CI kontrolü → ortak migration komutu → rol ve grant hazırlığı → runtime ve E2E geçişi → migration image. AWS’de ilk sıra: lokal Terragrunt/Terraform ile altyapı, imajlar ve task revision’ı → CloudShell’de rol SQL’i ve parolalar → ECS konsolunda ilk Migration task’ı → CloudShell’de grant SQL’i → GitHub Actions üzerinden aynı commit’in ilk API yayını. [Deployment Plan, bölüm 3.2](2-deployment.md)

---

## [x] 1. Container Health Check

### Ön Koşul

Production `Dockerfile` ve `/api/health/live` endpoint'i mevcut olmalıdır.

### Özet

Production `Dockerfile` içine `/api/health/live` üzerinden bağımlılık kontrolü yapmadan `204 No Content` dönen container health check tanımı eklenir.

### Amaç

ECS ve Docker çalışma zamanında uygulamanın canlılığını harici bağımlılıklardan etkilenmeden doğru biçimde tespit etmek.

### Kazanım

Standartlaştırılmış, deterministik ve false-positive üretmeyen liveness health check yapılandırması.

### Teknik Kararlar

- Production `Dockerfile` health check'i `/api/health/live` kullanır. Ayarlar `interval=30s`, `timeout=10s`, `start-period=5s` ve `retries=3`.
- `/api/health/live` bağımlılık kontrolü yapmadan `204 No Content` döndürür.

### Eylem Planı

- [x] **1. [Proje]** Production `Dockerfile` health check ayarlarını `/api/health/live` (`204`, `30s`/`10s`/`5s`/`retries=3`) ile yapılandır.
    - **Doğrulama:** Production image üzerinde Docker health check komutu exit code `0` dönmeli.
    - **Yapılanlar:** Production `Dockerfile` health check'i `/api/health/live` endpoint'ine bağlandı ve liveness'in bağımlılık kontrolü olmadan `204 No Content` döndüğü doğrulandı.

---

## [x] 2. PostgreSQL sürümü

### Ön Koşul

AWS RDS `eu-north-1` bölgesinde hedef PostgreSQL sürüm ve instance uyumluluğu doğrulanmalıdır.

### Özet

Lokal Docker Compose ve CI/E2E ortamları AWS RDS hedefiyle birebir uyumlu PostgreSQL `18.7-alpine3.23` sürümüne ve çok platformlu digest'ine sabitlenir.

### Amaç

Lokal geliştirme, CI/E2E ve AWS production arasında veritabanı motoru sürüm farkından kaynaklanabilecek davranış sapmalarını önlemek.

### Kazanım

Çok platformlu digest ile sabitlenmiş, SCRAM parola doğrulaması ve E2E paketi doğrulanmış PostgreSQL `18.7` altyapısı.

### Teknik Kararlar

- PostgreSQL `18.7`, RDS for PostgreSQL için GA. `eu-north-1` bölgesindeki `db.c6gd.medium` Multi-AZ DB Cluster kombinasyonu 6 Aralık 2026 tarihli RDS API sorgusuyla doğrulandı. [AWS RDS sürüm takvimi](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-release-calendar.html) · [Deployment Plan, bölüm 2.4](2-deployment.md)
- Lokal Docker Compose ve CI/E2E aynı `18.7-alpine3.23` etiketi ve çok platformlu digest'i kullanır. Mevcut lokal volume korunur. [PostgreSQL 18.7 yükseltme notları](https://www.postgresql.org/docs/release/18.7/)

### Eylem Planı

- [x] **1. [Proje]** Lokal Docker Compose ve CI/E2E PostgreSQL servislerini `18.7-alpine3.23` çok platformlu digest'ine sabitle.
    - **Doğrulama:** Geçici bir volume'da `18.4` ile yazılan veri `18.7` ile okunabilmeli; mevcut lokal volume korunmalı.
    - **Yapılanlar:** Compose ve CI/E2E `18.7-alpine3.23` digest'ine sabitlendi; `18.4` → `18.7` veri uyumluluğu doğrulandı ve mevcut lokal volume korundu.

- [x] **2. [Lokal]** İzole PostgreSQL `18.7` servisinde SCRAM parola doğrulaması, `drizzle:push`, pg-boss `migrate` / `doctor` ve E2E test paketini çalıştır.
    - **Doğrulama:** E2E paketi ve pg-boss kontrolleri hatasız geçmeli.
    - **Yapılanlar:** İzole `18.7` servisinde TCP üzerinden SCRAM parola doğrulaması, `drizzle:push`, pg-boss `migrate` / `doctor` ve E2E paketi doğrulandı (`552` test geçti, `1` test atlandı).

---

## [x] 3. Drizzle başlangıç migration'ı ve CI kontrolü

### Ön Koşul

Bölüm 2 (PostgreSQL `18.7` sürüm sabitlemesi) tamamlanmış olmalıdır.

### Özet

Uygulama schema tanımlarından ilk Drizzle migration dosyası ve metadata'sı üretilir; CI `quality.yml` içine çalışan DB gerektirmeyen `drizzle:check` ve `drizzle:generate:check` kontrolleri eklenir.

### Amaç

Şema değişikliklerinin versiyonlu migration geçmişiyle yönetilmesini zorunlu kılmak ve unutulan migration'ları CI aşamasında yakalamak.

### Kazanım

Tekrarlanabilir Drizzle başlangıç migration'ı ve `drizzle/**` değişikliklerini kapsayan otomatik statik şema tutarlılık denetimi.

### Teknik Kararlar

- [İlk migration](../../drizzle/0000_mushy_imperial_guard.sql) ve Drizzle metadata'sı uygulama schema tanımlarından üretilir; mevcut lokal veritabanları için geçiş Bölüm 10'da ele alınır.
- `quality.yml`, çalışan bir PostgreSQL servisine ihtiyaç duymadan test `DATABASE_URL` değeriyle `drizzle:check` ve `drizzle:generate:check` çalıştırır. `pipeline.yml` push ve pull request için `drizzle/**` değişikliklerini kapsar.
- `drizzle:check` Drizzle migration geçmişini denetler. `drizzle:generate:check`, `drizzle:generate` çalıştırır ve `drizzle/` altında yeni veya değişmiş dosya oluştuğunda ya da Drizzle son snapshot ile uyumu teyit edemediğinde başarısız olur. pg-boss schema geçmişi kendi paketinde kalır.

### Eylem Planı

- [x] **1. [Proje]** Uygulama schema tanımlarından başlangıç Drizzle migration'ını üret ve `quality.yml` / `pipeline.yml` CI kontrollerini ekle.
    - **Doğrulama:** Boş izole PostgreSQL `18.7` üzerinde migration uygulanmalı; ikinci çalıştırmada yeni migration kaydı oluşmamalı.
    - **Yapılanlar:** `drizzle/0000_mushy_imperial_guard.sql` üretildi, boş izole PostgreSQL `18.7`'de idempotent uygulandığı doğrulandı ve `quality.yml` / `pipeline.yml` kontrolleri eklendi.

---

## [x] 4. Lokal dizin yapısı ve ignore kuralları

### Ön Koşul

Mevcut lokal Compose, observability ve ignore dosyaları incelenmiş olmalıdır.

### Özet

Lokal çalışma ortamı dosyaları `local/`, ortak deployment image/konfigürasyon dosyaları `docker/` altında ayrıştırılır; lokal/CI servis ayarları sadeleştirilir ve `.gitignore` / `.dockerignore` kuralları sıkılaştırılır.

### Amaç

Lokal ortam kimlik bilgilerinin veya geliştirme dosyalarının Docker build context'ine ya da Git geçmişine sızmasını önlemek ve ortak altyapı yapısını sadeleştirmek.

### Kazanım

Temiz `local/` vs `docker/` ayrımı, sadeleştirilmiş lokal/CI servis tanımları ve doğrulanmış Git/Docker ignore sınırları.

### Teknik Kararlar

- `local`, geliştiricinin bilgisayarındaki çalışma ortamını; `development`, değişikliklerin entegre edildiği Git branch'ini; `production`, ilk ve tek AWS deployment ortamını; `test` ise izole test ortamını ifade eder. AWS development ortamı şimdilik oluşturulmaz. Lokal doğrulamada production-grade image ve ortak migration akışı kullanılır. İleride eklenecek AWS development ortamı aynı image yapısını ve uygulama davranışını kullanacak; altyapı, configuration ve kimlik bilgileri ayrı olacak.

```text
/
├── local/
│   ├── .env
│   ├── docker-compose.yml
│   ├── docker-compose.dev.yml
│   ├── docker-compose.prod.yml
│   └── otel-collector/
│       ├── .env
│       ├── .env.example
│       └── docker-logs.yml
├── docker/
│   └── otel-collector/
│       └── config.yml
├── script/
│   └── seaweedfs/
│       ├── s3.json
│       └── setup.sh
├── src/
├── test/
├── .env.example
├── .env.test
└── Dockerfile
```

- Lokal API için kökteki `.env.example` dosyasını `local/.env` olarak kopyala. Compose, hostta çalışan uygulama ve Drizzle bu dosyayı kullanır. `.env.test` izole test ortamına aittir.
- [Lokal PostgreSQL hazırlığını](../../local/README.md) tamamla. Watch modu için `npm run docker:dev:build` ve `npm run docker:dev:up` komutlarını kullan. Production image provası için `npm run docker:prod:build` ve `npm run docker:prod:up` komutlarını kullan.
- Telemetry için `local/otel-collector/.env.example` dosyasını aynı dizinde `.env` olarak kopyala ve ilgili `docker:dev:telemetry:up` veya `docker:prod:telemetry:up` komutunu çalıştır.
- Lokal migration için repository kökünden `npm run build`, ardından `npm run db:migrate:init` çalıştır. Test veritabanı için migration komutunu `NODE_ENV=test` ile çalıştır.
- Doğrudan Compose kullanırken repository kökünden `docker compose --project-directory . --env-file local/.env -f local/docker-compose.yml -f local/docker-compose.dev.yml` ile başla. Proje dizini ayarı, göreli yolları ve mevcut Compose proje/volume adlarını korur.

#### Dizin ve erişim kuralları

- Lokal çalışma ortamına özgü Compose, environment ve destekleyici configuration/script dosyalarını kök `local/` altında düzenle. `docker/local/` veya `docker/otel-collector/local/` oluşturma. `docker/` altında yalnızca deployment image'ları ve ortak configuration dosyalarını tut.
- Lokal Compose ve CI/E2E, `script/seaweedfs/` altındaki ortak configuration ve setup script'ini kendi bucket'ları için kullanır. Test kodu ve test yardımcıları `test/` altında kalır. Lokal API, Collector ve test ortamı kendi environment dosyalarını kullanır.
- Kök dizindeki `.env.observability` ve `.env.observability.example` dosyalarını `local/otel-collector/.env` ve `local/otel-collector/.env.example` olarak taşı. Lokal Docker host log overlay'ini `local/otel-collector/docker-logs.yml` konumuna taşı. Compose `env_file` ve mount yollarını güncelle; Collector kimlik bilgilerine yalnız Collector erişebilsin. Eski dosya referanslarını kaldır.
- Taşınan dosyalara ait npm script'lerini, Compose build context, `env_file`, interpolation ve volume mount yollarını, lokal environment yükleme mekanizmasını ve ilgili dokümantasyonu güncelle. Compose dosyalarındaki göreli yolları yeni konuma göre çözümle; root Dockerfile ve ortak configuration erişimini koru. CI path filtrelerini yeni dosya yollarına göre güncelle.
- Compose dev/prod varyantları yalnızca lokal kaynak kodu ile çalışma ve production image rehearsal modlarını ifade eder; AWS development/production deployment configuration'ı olarak kullanılmaz. Migration komutunun lokal çalışmasını bozma.
- API container'ına yalnızca gerekli dosyaları ve kendi runtime kimlik bilgilerini erişilebilir kıl; geniş bind mount'ların Collector, migration, test cleanup veya altyapı kimlik bilgilerini açığa çıkarmadığını doğrula. Mevcut lokal veri volume'larını koru; Compose dosyalarının taşınmasıyla project/volume isimlerinin istemeden değişmesini engelle.

#### Lokal ve CI/E2E Configuration Sadeleştirmesi

- Lokal Compose ve test servislerinde işlevsel çalışma veya test için gerekli olmayan tuning ayarlarını kaldır. Kullanılmayan volume, environment variable ve configuration referanslarını temizle; mevcut kullanıcı verilerini silme.
- Valkey için özel `maxmemory`, eviction policy, bellek rezervi ve persistence tuning ayarlarını yalnızca doğrulanan davranış gerektiriyorsa kullan. CI/E2E pipeline'ında production Parameter Group benzeri ayrıntılı configuration oluşturma.
- Lokal Compose ortak Collector yapılandırmasını kullanır. Disk tabanlı gönderim kuyruğu ve Docker log okuma konumu mevcut `otel_collector_data` volume'unda saklanır. CI'da telemetry servisini test gerektirmedikçe başlatma.
- Engine uyumluluğu, PostgreSQL least privilege ve parola doğrulaması, ortak migration/provisioning, Valkey namespace ayrımı ve test determinizmi gereksinimlerini koru. Test servislerinde doğrulanan davranışın gerektirdiği ayarları kullan.
- Production kaynak kapasitesi, eviction, connection pool tuning ve telemetry retry/buffering/storage ayrıntılarını Deployment Plan'da ([PostgreSQL](2-deployment.md), [Valkey](2-deployment.md), [connection pool](2-deployment.md#database-connection-pool) ve [telemetry](2-deployment.md)) belirle ve AWS deployment aşamasında uygula. Onaylanmış production mimari kararlarını değiştirme.

#### Git ve Docker ignore kuralları

- Repository'nin `.gitignore`, root `.dockerignore` ve bağımsız image build context'lerine ait `.dockerignore` dosyalarını yeni dizin yapısı ve gerçek kullanım üzerinden gözden geçir. Tekrarlanan, eski veya gereksiz kuralları kaldır; ignore kurallarını yalnızca gerçekten gerekli dosya ve dizinlerle sınırla.
- Gerçek `.env` dosyalarını, secret ve private key'leri Git ve Docker build context'lerinden hariç tut. Secret içermeyen `.env.example`, `.env.test` ve `local/otel-collector/.env.example` Git'te tutulur. Root Docker build context'i `.env.*` dosyalarını ve `local/` dizinini dışarıda bırakır.
- Her Docker build context'ini bağımsız değerlendir. Root context'te `script/`, `docker/` ve `local/` dizinlerini dışarıda tut. `drizzle/` istisnasını Bölüm 11'de ekle. Sidecar context kurallarını ilgili imajın yapılandırmasıyla birlikte tanımla.
- `git check-ignore` ile gerekli ignore/exception davranışlarını, Docker build ile gerekli dosyaların erişilebilirliğini ve hassas dosyaların build context/image dışında kaldığını doğrula. Ignore kurallarının önceden track edilen secret'ları Git geçmişinden kaldırmadığını dikkate al. Valkey volume ayarları Bölüm 12'de yer alır.

### Eylem Planı

- [x] **1. [Proje]** `local/` ve `docker/` dizin yapısını yeniden düzenle; npm script'lerini, Compose yollarını, CI path filtrelerini ve `.gitignore` / `.dockerignore` kurallarını güncelle.
    - **Doğrulama:** Compose'un dört kombinasyonu aynı proje/volume adlarını çözümlemeli; `git check-ignore` ve Docker build context'i hassas dosyaları dışarıda bırakmalı.
    - **Yapılanlar:** Dizin ayrımı, sadeleştirme ve ignore kuralları tamamlandı; API dosya mount'ları salt okunur kaynak kodu ve build configuration ile sınırlandırıldı.

- [x] **2. [Lokal]** Geliştirme/production image build'lerini, Collector OTLP iletimini, lokal migration'ı ve SeaweedFS bucket kurulumunu doğrula.
    - **Doğrulama:** Build'ler hatasız tamamlanmalı; Collector trace, metric ve Docker loglarını iletmeli; migration ve SeaweedFS izole servislerle çalışmalı.
    - **Yapılanlar:** Geliştirme ve production image build'leri tamamlandı; Git/Docker ignore ve image içeriği doğrulandı; Collector geçici OTLP hedefine trace/metric/log iletti; lokal migration ve SeaweedFS kurulumu doğrulandı.

---

## [x] 5. OpenTelemetry Collector image

### Ön Koşul

Bölüm 4 (`local/` ve `docker/` dizin ayrımı) tamamlanmış olmalıdır.

### Özet

`docker/otel-collector/` altında non-root, multi-arch (`linux/amd64`, `linux/arm64`) OpenTelemetry Collector image'ı ve AWS ortamları için ortak telemetry delivery politikası hazırlanır.

### Amaç

Collector'ı NestJS ile aynı ECS task'ında bağımsız sidecar olarak çalıştırmaya hazır hale getirmek ve Collector ile Fluent Bit arasında tutarlı dayanıklılık kuralları tanımlamak.

### Kazanım

Digest sabitli, non-root, multi-arch Collector image'ı ve belgelenmiş ortak buffering/retry/shutdown politikası.

### Teknik Kararlar

- Ortak configuration'ı `docker/otel-collector/` altında tut; lokal çalışma ortamına özgü dosyaları kök `local/` dizininde ayır (Bölüm 4).
- Collector build context'ine ayrı `.dockerignore` ekle. Lokal environment dosyaları ve log overlay'i build context dışında kalsın.
- `docker/otel-collector/config.yml`: Lokal Compose ve AWS Collector için ortak OTLP receiver, metrics/traces pipeline ve exporter yapılandırması. Ortak disk kuyruğu, retry ve memory limiter ayarlarını bu dosyada tut. AWS dağıtımında hedef kapasite ve dayanıklılık değerlerini deployment planına göre uygula.
- `local/otel-collector/docker-logs.yml`: Yalnızca lokal Docker host log collection overlay'i. Local Docker Compose, ortak configuration ve overlay'i volume mount ile kullansın.
- `docker/otel-collector/Dockerfile`: Ortak configuration'ı image'a dahil et; lokal overlay'i dahil etme. Build context olarak `docker/otel-collector/` dizinini kullan. Production deployment ve ileride eklenecek AWS development ortamı için aynı Dockerfile ve image yapısını kullan; ayrı `development/` veya `production/` build dizinleri oluşturma.
- Listen address, Grafana endpoint'i ve kimlik bilgileri gibi ortama özgü değerleri environment variable üzerinden sağla. Gereksiz configuration kopyaları oluşturma; ayrı overlay yalnızca gerçek bir ortam farkı gerektiğinde ekle.
- Collector'ı NestJS ile aynı ECS task içerisinde bağımsız sidecar olarak çalışmaya hazırla. Base image digest pinning ve non-root execution gereksinimlerini sağla.
- OTLP/HTTP üzerinden metrics ve traces alarak Grafana Cloud'a ileten mevcut pipeline'ı koru. Docker Compose log overlay'ini (`local/otel-collector/docker-logs.yml`) yalnızca lokal ortamda kullan; production image'a dahil etme.
- Production image ve configuration yapısını deployment aşamasında disk-backed queue, memory limiter ve retry ayarları uygulanabilecek şekilde hazırla. Grafana kimlik bilgilerini runtime configuration üzerinden al; image'a dahil etme.

#### Ortak Telemetry Delivery Politikası

| Ortak değer                      | OTel Collector         | Fluent Bit              |
| -------------------------------- | ---------------------- | ----------------------- |
| Retry sınırı: yok                | `max_elapsed_time: 0s` | `Retry_Limit no_limits` |
| Başlangıç/base: 1 s              | `initial_interval: 1s` | `scheduler.base 1`      |
| Nominal backoff üst sınırı: 30 s | `max_interval: 30s`    | `scheduler.cap 30`      |

- Bu politika AWS deployment ortamları için geçerlidir; lokal ve CI/E2E ortamlarında aynı dayanıklılık ayarlarını uygulama zorunluluğu yoktur. Ortak değerleri `agent/observability.md` içinde belgele; production Collector ve Fluent Bit configuration'larını tutarlı tut.
- **Buffering:** Disk-backed queue kullan; disk ve RAM tüketimini sınırla. Buffer kapasitesini telemetry hacmi ve hedef kesinti toleransına göre deployment aşamasında belirle; bileşenlerin farklı kapasite birimlerini dikkate al.
- **Retry:** Retry edilebilir export hatalarında süre/adet sınırı uygulama. Exponential backoff ve jitter kullan. Aynı parametre değerlerini tüm forwarding pipeline'larında kullan; farklı jitter algoritmaları ve sunucu retry talimatları nedeniyle gerçek bekleme sürelerinin birebir aynı olmasını bekleme.
- **Failure handling:** Retry edilemeyen hataları sınırsız retry kapsamına alma. Export failure, retry, buffer saturation ve dropped telemetry sinyallerini izlenebilir kıl. Telemetry kesintisi uygulama trafiğini engellememeli.
- **Shutdown:** Native graceful shutdown ve best-effort backlog flush mekanizmalarını kullan; custom flush mekanizması geliştirme. Bekleyen telemetry verilerini tanınan kapanış süresi içinde göndermeyi dene; tüm backlog'un teslim edilmesini garanti etme ve kapanışı süresiz engelleme (`src/tracing.ts` içindeki `otelSDK.shutdown()`, Collector yerleşik `SIGTERM`, Fluent Bit `Grace` + `storage.backlog.flush_on_shutdown on`, ECS container shutdown ordering ve `stopTimeout > Grace`).
- **Storage:** Fargate'te task-local ephemeral storage kullan. Task silindiğinde gönderilmemiş veri kaybı kabul edilir. EFS, S3 arşivi ve harici durable queue kullanılmaz. Buffer dolduğunda, veri queue'ya alınamadığında veya retry edilemeyen hatalarda veri kaybı mümkündür.
- Bu politika telemetry forwarding katmanına aittir; uygulama/business retry davranışını değiştirme. Diğer telemetry exporter'larında (varsa) aynı ilkeleri destekledikleri ölçüde uygula ve sınırlamalarını belgele; SDK seviyesinde sınırsız retry veya disk buffering varsayma.

### Eylem Planı

- [x] **1. [Proje]** `docker/otel-collector/` Dockerfile, `.dockerignore` ve ortak `config.yml` yapılandırmasını hazırla.
    - **Doğrulama:** Lokal overlay ve secret dosyaları build context dışında kalmalı; base image digest sabitli ve non-root olmalı.
    - **Yapılanlar:** `docker/otel-collector/` altında Dockerfile, `.dockerignore` ve ortak `config.yml` oluşturuldu.

- [x] **2. [Lokal]** İmajı `linux/amd64` ve `linux/arm64` için derleyip non-root sahiplik, config ve OTLP iletimini doğrula.
    - **Doğrulama:** Her iki mimaride build geçmeli, non-root disk kuyruğu sahipliği ve yerel OTLP iletimi çalışmalı.
    - **Yapılanlar:** İmaj `linux/amd64` ve `linux/arm64` için derlendi; non-root kullanıcı, disk kuyruğu dizin sahipliği ve imaja alınan config doğrulandı. Yerel testte sidecar trace/metric, Docker overlay ile çalışan Collector ise ayrıca log iletti _(ECS task bağlantısı ve Grafana Cloud doğrulaması deployment aşamasındadır)_.

---

## [x] 6. FireLens ve Fluent Bit

### Ön Koşul

Bölüm 5 (Ortak Telemetry Delivery Politikası) tamamlanmış olmalıdır.

### Özet

`docker/fluent-bit/` altında FireLens için non-root, multi-arch (`linux/arm64`, `linux/amd64`) Fluent Bit log-router image'ı, parser ve Loki output yapılandırması hazırlanır.

### Amaç

ECS Fargate üzerinde `awsfirelens` ile uygulama ve sidecar loglarını CloudWatch Logs kullanmadan doğrudan Grafana Loki'ye iletmeye hazır log router oluşturmak.

### Kazanım

Pino trace alanlarını, parçalı kayıt birleştirmeyi ve stderr iletimini destekleyen doğrulanmış non-root Fluent Bit image'ı.

### Teknik Kararlar

- FireLens için parser ve Loki output hazır olmalı; Grafana kimlik bilgileri runtime'da sağlanır.
- ECS task bağlantısı, production filesystem buffering, retry ve canlı Grafana Cloud doğrulaması [Deployment Plan, bölüm 4.2](2-deployment.md#fluent-bit--firelens) kapsamında yapılır.

### Eylem Planı

- [x] **1. [Proje]** `docker/fluent-bit/` altında non-root log-router Dockerfile, parser ve Loki output yapılandırmasını oluştur.
    - **Doğrulama:** İmaj non-root olmalı ve Grafana kimlik bilgilerini imaja gömmemeli.
    - **Yapılanlar:** `docker/fluent-bit/` altındaki non-root log-router image ve FireLens yapılandırması hazırlandı.

- [x] **2. [Lokal]** İmajı `linux/arm64` ve `linux/amd64` için derleyip yerel Unix socket ve HTTPS Loki alıcısıyla test et.
    - **Doğrulama:** Pino trace alanları, parçalı kayıtların birleştirilmesi ve stderr iletimi çalışmalı.
    - **Yapılanlar:** `linux/arm64` ve `linux/amd64` build'leri alındı; yerel Unix socket ve HTTPS Loki alıcısıyla Pino trace alanları, parçalı kayıt birleştirme ve stderr iletimi AMD64 üzerinde doğrulandı.

---

## [x] 7. CI tetikleyicileri

### Ön Koşul

Mevcut `.github/workflows/pipeline.yml` yapısı incelenmiş olmalıdır.

### Özet

`pipeline.yml` tetikleyicileri ve `paths` filtreleri `main`/`development` push ve PR akışlarıyla hizalanır; dokümantasyon-only değişikliklerde otomatik CI atlanır.

### Amaç

Gereksiz CI koşularını önlemek, her branch'te manuel tam CI imkânı sunmak ve release kapsamındaki `main` push'larını güvenli CD temeline bağlamak.

### Kazanım

Path filtreli, manuel tetiklenebilir ve sonraki otomatik AWS deployment akışına uyumlu CI pipeline yapılandırması.

### Teknik Kararlar

- [Pipeline](../../.github/workflows/pipeline.yml), mevcut `paths` filtreleriyle `main` ve `development` push'larında ve bu branch'leri hedefleyen PR'larda otomatik çalışır. Yalnızca dokümantasyon ve örnek ortam dosyası değiştiğinde otomatik workflow atlanır. Her branch'te manuel tam CI çalıştırılabilir.
- CI sonuçlarını merge yetkisine sahip kişi değerlendirir. Dokümantasyon ve SDK yayını, başarılı CI sonrası `main` push'larında ve `main` üzerindeki manuel çalıştırmalarda yapılır. Otomatik AWS production deployment, dağıtılacak kaynak revizyonu için başarılı CI gerektirir ve release kapsamındaki `main` push'unda çalışır.

### Eylem Planı

- [x] **1. [Proje]** `pipeline.yml` tetikleyici ve `paths` filtrelerini `main`/`development` ve manuel tam CI akışına göre yapılandır.
    - **Doğrulama:** Docs-only değişiklikler otomatik CI'ı atlamalı; manuel tetikleme her branch'te tam CI çalıştırmalı.
    - **Yapılanlar:** `pipeline.yml` tetikleyicileri ve `paths` filtreleri tanımlandı ve doğrulandı.

---

## [x] 8. pg-boss provisioning ve ortak migration komutu

### Ön Koşul

Bölüm 3 (Drizzle başlangıç migration'ı) tamamlanmış olmalıdır.

### Özet

Bağımsız `pg-boss:provision` TypeScript CLI entrypoint'i ve tüm ortamlarda ortak kullanılan `npm run db:migrate:init` migration + queue provisioning komutu oluşturulur.

### Amaç

Uygulama başlangıcından bağımsız, idempotent ve tüm ortamlarda (lokal, CI/E2E, AWS Migration task) birebir aynı çalışan şema ve kuyruk hazırlık akışı sağlamak.

### Kazanım

İdempotent `pg-boss:provision` CLI'ı ve üç adımlı ortak `npm run db:migrate:init` komutu.

### Teknik Kararlar

- Bağımsız TypeScript CLI entrypoint ve `pg-boss:provision` npm komutu oluştur.
- Ortak queue tanımlarını ve mevcut `provisionJobQueue()` fonksiyonunu yeniden kullan. Queue tanımlarını consumer instance'larından bağımsız erişilebilir kıl; tekrar tanımlama.
- DLQ/redrive ve feature queue'larını bağımlılık sırasına göre oluştur. Retry, dead-letter ve notification ayarlarını reconcile et; immutable ayarları doğrula.
- Komutu idempotent yap. Worker başlatma, job tüketme veya mevcut job'ları silme. Kaynakları kapat ve hata durumunda non-zero exit code döndür.

#### Ortak komut

- Local development, local E2E, CI/E2E ve AWS ortamlarında aynı `npm run db:migrate:init` komutunu kullan:
    1. `npm run drizzle:migrate` — Repository'deki uygulama migration'larını uygula.
    2. `npm run pg-boss:migrate` — pg-boss schema migration'larını uygula.
    3. `npm run pg-boss:provision` — Uygulama kuyruklarını hazırla. Önceki runtime migration'larından yarım kalmış pg-boss arka plan işi varsa işlemi durdur.
- `pg-boss:doctor` CI'da E2E veritabanına migration uygulandıktan sonra çalışır. Operatör, AWS'de şema farkı şüphesinde komutu elle çalıştırabilir.
- `db:migrate:init` ve `pg-boss:provision`, Nest build çıktısından çalışır.
- Tüm alt komutları aynı writer ve kimliğe yönlendir. Uygulama ve Drizzle için kullanılan `DATABASE_URL` değerini, pg-boss CLI'ın beklediği `PGBOSS_DATABASE_URL` değerine ortak komutta bağla. Lokal ve CI'da bütün adımların aynı veritabanına bağlandığını doğrula; host üzerinde çalışırken Drizzle'ın mevcut Compose hostname çözümünü hesaba kat.
- Herhangi bir adım hata verirse komut non-zero dönsün. AWS Migration task'ı bağlantı için `app_migration` kimliğini, geçici E2E veritabanları kendi PostgreSQL servis hesabını kullanır. Migration ve queue değişikliklerinin rolling deployment ve rollback sırasında önceki uygulama sürümüyle uyumunu koru. Initial root bu komutun dışında kalır.

### Eylem Planı

- [x] **1. [Proje]** `pg-boss:provision` CLI entrypoint'ini ve üç adımlı `npm run db:migrate:init` ortak komutunu geliştir.
    - **Doğrulama:** Komut Nest build çıktısından çalışmalı, tüm alt komutlar aynı writer'a bağlanmalı ve hata durumunda non-zero dönmeli.
    - **Yapılanlar:** Bağımsız `pg-boss:provision` CLI'ı ve `npm run db:migrate:init` komutu oluşturuldu.

- [x] **2. [Lokal]** İzole PostgreSQL `18.7` üzerinde ortak komutu lokal ve CI bağlantı ayarlarıyla ikişer kez çalıştır.
    - **Doğrulama:** İkinci çalıştırmada queue ayarları reconcile edilmeli ve bekleyen job'lar korunmalı.
    - **Yapılanlar:** Ortak komut izole PostgreSQL `18.7` üzerinde lokal ve CI bağlantı ayarlarıyla ikişer kez doğrulandı; queue ayarları reconcile edildi ve bekleyen job korundu _(runtime ve CI geçişi Bölüm 10'da tamamlandı)_.

---

## [x] 9. PostgreSQL rolleri ve bootstrap

### Ön Koşul

Bölüm 8 (`npm run db:migrate:init` ortak komutu) tamamlanmış olmalıdır.

### Özet

`app_migration`, `app_runtime` ve `app_replica` rollerinin en az ayrıcalık sınırları belirlenir; operatörün CloudShell üzerinden çalıştıracağı bootstrap/grant SQL dosyaları hazırlanıp izole PostgreSQL'de doğrulanır.

### Amaç

DDL ve kuyruk tanımı yetkisini uygulama runtime'ından ayırmak, audit tablosunu append-only korumak ve read-replica erişimini yalnızca izinli read-model tablolarıyla sınırlamak.

### Kazanım

Tekrar çalıştırılabilir operatör SQL betikleri ([postgresql/README.md](postgresql/README.md)) ve negatif yetki testleriyle doğrulanmış üçlü rol modeli.

### Teknik Kararlar

- `app_migration` uygulama ve pg-boss schema migration'ları ile queue provisioning için gerekli yetkilere sahip olur.
- `app_runtime` uygulama işlemleri, transaction, job yayınlama, tüketim ve pg-boss bakımı için gerekli minimum yetkilere sahip olur. Database owner, superuser ve DDL yetkisi verilmez.
- `app_replica` yalnız gerekli schema ve nesneleri okuyabilir.
- `npm run db:migrate:init` verilen writer bağlantısıyla Drizzle ve pg-boss migration'larını uygular ve uygulama kuyruklarını hazırlar. Rol oluşturma ve yetki yönetimi AWS'deki manuel `psql` işlemine aittir.
- [Operatör kılavuzundaki](postgresql/README.md) ilk SQL dosyası rol, bağlantı ve veritabanı düzeyindeki varsayılan yetkileri kurar. İkinci dosya ilk migration'ın oluşturduğu nesnelerin grant'lerini ve audit şemasının varsayılan yetkilerini uygular. Audit yazımı append-only kalır. `app_replica` yalnız kullandığı read model tablolarını okur. pg-boss job işlemleri ve veri bakımı runtime'da, kuyruk tanımı ve DDL migration rolünde kalır. SQL tekrar uygulandığında mevcut parolalar ve veriler korunur. [PostgreSQL varsayılan yetkileri](https://www.postgresql.org/docs/18/sql-alterdefaultprivileges.html)
- AWS API için `DATABASE_URL` writer'da `app_runtime`, reader kullanıldığında `DATABASE_REPLICA_URL` reader'da `app_replica` olur. Migration task'ının `DATABASE_URL` değeri writer'da `app_migration` kullanır. Lokal geliştirme mevcut PostgreSQL servis hesabını kullanabilir. Lokal test ve CI geçici PostgreSQL container'ının mevcut kullanıcısıyla çalışır.
- NestJS başlangıcı ve normal E2E geçişi Bölüm 10'da ele alınır. Üretim rolleri, ilk AWS deployment'ında yetkili operatör tarafından RDS üzerinde oluşturulur. [Deployment Plan, bölüm 2.4](2-deployment.md) · [Bölüm 3.2](2-deployment.md)

### Eylem Planı

- [x] **1. [Proje]** `docs/deployment/postgresql/` altında operatör kılavuzunu, `01-before-migration.sql` ve `02-after-migration.sql` dosyalarını hazırla.
    - **Doğrulama:** SQL tekrar uygulandığında mevcut parolalar ve veriler korunmalı; audit append-only kalmalı.
    - **Yapılanlar:** Operatör kılavuzu ve iki aşamalı rol/grant SQL betikleri hazırlandı.

- [x] **2. [Lokal]** Parola doğrulamalı izole PostgreSQL `18.7` üzerinde operatör SQL'ini ve `db:migrate:init` akışını el ile doğrula.
    - **Doğrulama:** Runtime uygulama/pg-boss işlemleri geçmeli; runtime DDL, audit update/delete, replica yazma ve kapsam dışı okumalar reddedilmeli.
    - **Yapılanlar:** İzole PostgreSQL `18.7`'de operatör SQL'i ve `db:migrate:init` akışı doğrulandı; pozitif ve negatif yetki kontrollerinin tamamı geçti, tekrar çalıştırmada parolalar ve kayıtlar korundu.

---

## [x] 10. Runtime ve E2E geçişi

### Ön Koşul

Bölüm 8 ve Bölüm 9 tamamlanmış olmalıdır.

### Özet

Runtime'daki otomatik migration/queue provisioning kaldırılır (`migrate: false`), CI/E2E `npm run db:migrate:init` akışına geçirilir ve mevcut `drizzle:push` lokal veritabanları için veri koruyan baseline prosedürü eklenir.

### Amaç

Uygulama başlangıcında beklenmeyen şema/kuyruk mutasyonunu önlemek ve E2E/CI testlerini üretimle birebir aynı migration akışıyla çalıştırmak.

### Kazanım

`migrate: false` ile çalışan, kuyruk uyumluluğunu startup'ta doğrulayan runtime ve `db:migrate:init` tabanlı CI/E2E hattı.

### Teknik Kararlar

- Tüm ortamlarda runtime schema migration, queue oluşturma ve configuration değiştirme işlemlerini kaldır; pg-boss client'ında `migrate: false` kullan. Queue varlığını ve uyumluluğunu doğruladıktan sonra worker'ları başlat; uyumsuzlukta startup başarısız olsun. Ortama göre otomatik provisioning istisnası oluşturma.
- E2E test altyapısında testler arası cleanup sırasında migration geçmişini ve provision edilmiş uygulama queue tanımlarını koru; yalnızca senaryo verilerini ve job'ları temizle. Test senaryosuna özgü geçici kaynakların yönetimini ortak uygulama provisioning'inden ayrı tut.
- Bölüm 9'daki izole rol doğrulamasında NestJS'i `app_runtime` ile başlat. Normal lokal geliştirmede mevcut servis hesabını kullan.
- Lokal geliştirmede ve production image provasında migration ve queue provisioning komutunu host üzerinde çalıştır. Migration image'ı AWS task'larında kullanılır.
- Lokal E2E ve CI, tek kullanımlık PostgreSQL servisinin mevcut kullanıcısıyla migration, queue provisioning, uygulama ve test cleanup işlemlerini yürütür. Bu akıştan rol bootstrap'ını ve production grant adımını çıkar. `e2e-test.yml` içindeki `drizzle:push -- --force` adımını `npm run db:migrate:init` ile değiştir. Migration ve provisioning başarılı olunca E2E ve dinamik contract testlerini başlat.
- `.env.test` ve test helper'ları izole test servisinin tek hesabını kullanır. İlgili unit/E2E testlerini güncelle.
- İlk Drizzle migration'ından önce `drizzle:push` ile hazırlanmış lokal veritabanlarında [veriyi koruyan baseline adımlarını](../../local/README.md#adopt-the-initial-migration-on-a-database-created-with-drizzlepush) uygula.

### Eylem Planı

- [x] **1. [Proje]** Runtime'da `migrate: false` + startup queue doğrulaması uygula; E2E cleanup, test helper'ları ve `e2e-test.yml` akışını `npm run db:migrate:init` ile güncelle; lokal baseline kılavuzunu ekle.
    - **Doğrulama:** Runtime otomatik migration/queue oluşturmamalı; test cleanup migration geçmişini ve 21 uygulama kuyruğunu korumalı.
    - **Yapılanlar:** Runtime, test altyapısı, `e2e-test.yml` ve lokal baseline kılavuzu güncellendi.

- [x] **2. [Lokal]** Geçici PostgreSQL `18.7` üzerinde CI akışını ve lokal baseline provasını doğrula.
    - **Doğrulama:** `db:migrate:init` ve `pg-boss:doctor` sonrası E2E paketi geçmeli; baseline provasında mevcut veri korunmalı.
    - **Yapılanlar:** Geçici PostgreSQL `18.7` üzerinde `db:migrate:init` ve `pg-boss:doctor` sonrasında `552` E2E testi geçti (`1` test atlandı); migration geçmişi ve `21` uygulama kuyruğu korundu. Lokal baseline provasında mevcut veri korundu ve şema farkı varken migration kaydı yazılmadı.

---

## [x] 11. Migration image

### Ön Koşul

Bölüm 4, Bölüm 8 ve Bölüm 10 tamamlanmış olmalıdır.

### Özet

Root `Dockerfile` içinde `npm run db:migrate:init` çalıştıran ayrı `migration` build target'ı eklenir; production API ve migration imajları `linux/arm64` için derlenip izole PostgreSQL üzerinde doğrulanır.

### Amaç

Migration araçlarını ve CLI bağımlılıklarını production API imajının dışında tutarak aynı kaynak revizyonundan izole bir AWS Fargate Migration imajı üretmek.

### Kazanım

`linux/arm64` uyumlu, minimal ve doğrulanmış production + migration imaj çifti.

### Teknik Kararlar

- Root `Dockerfile` içinde Drizzle ve pg-boss araçlarını, migration dosyalarını ve CLI build çıktısını içeren ayrı Docker build target hazırla. Root `.dockerignore` içinde migration girdilerine izin ver. Operatör SQL'i, secret'lar ve environment dosyaları build context dışında kalır.
- Migration task'ı `npm run db:migrate:init` ile başlar. Production uygulama image'ı ile migration image'ını aynı kaynak revizyonundan üret. AWS Migration task definition'ı deployment aşamasına aittir.
- NestJS production ve migration image'larını hedef `linux/arm64` için native veya emülasyonla build et ve çalıştıklarını doğrula.

### Eylem Planı

- [x] **1. [Proje]** Root `Dockerfile` içine `migration` target'ını ve `.dockerignore` içine gerekli `drizzle/` istisnasını ekle.
    - **Doğrulama:** Operatör SQL'i, secret'lar ve env dosyaları build context dışında kalmalı; migration araçları production API target'ına sızmamalı.
    - **Yapılanlar:** `Dockerfile` `migration` target'ı ve `.dockerignore` güncellemeleri tamamlandı.

- [x] **2. [Lokal]** Production ve migration imajlarını `linux/arm64` için derleyip izole PostgreSQL üzerinde uçtan uca doğrula.
    - **Doğrulama:** Migration tekrar çalıştırıldığında geçmiş/kuyruklar korunmalı; API `app_runtime` ile açılıp liveness/readiness `204` dönmeli.
    - **Yapılanlar:** Her iki imaj `linux/arm64` için derlendi; izole PostgreSQL üzerinde operatör SQL'i ve migration çalıştırıldı, tekrar çalıştırmada geçmiş ve kuyruklar korundu; API `app_runtime` ile açıldı, readiness/liveness `204` döndü ve Docker healthcheck geçti.

---

## [x] 12. Valkey sürümü ve ElastiCache uyumluluğu

### Ön Koşul

AWS ElastiCache for Valkey `9.1` bölgesel uyumluluğu incelenmiş olmalıdır.

### Özet

Lokal Compose ve CI/E2E ortamları `valkey/valkey:9.1.5-alpine3.25` çok platformlu digest'ine geçirilir; session `HSETEX` Lua betikleri ve üç mantıksal store davranışı doğrulanır.

### Amaç

Lokal/CI bellek içi veri deposunu AWS ElastiCache for Valkey `9.1` hedefiyle uyumlu hale getirmek ve session/rate-limit/cache sözleşmelerinin Valkey üzerinde sorunsuz çalıştığını kanıtlamak.

### Kazanım

Valkey `9.1.5` digest'ine sabitlenmiş, `HSETEX` ve üç mantıksal store davranışları unit/E2E testleriyle doğrulanmış altyapı.

### Teknik Kararlar

- Stockholm (`eu-north-1`) bölgesinde node-based Amazon ElastiCache for Valkey `9.1` kurulumu deployment aşamasında yapılır. [AWS Valkey 9.1 duyurusu](https://aws.amazon.com/about-aws/whats-new/2026/06/amazon-elasticache-valkey-9-1/) · [Deployment Plan, bölüm 2.5](2-deployment.md)
- Lokal Compose ve CI/E2E resmi `valkey/valkey:9.1.5-alpine3.25` image'ını aynı çok platformlu digest ile kullanır. Lokal AOF kapalıdır. Session ve rate-limit ayrı Valkey volume'ları kullanır. Mevcut Redis volume'ları ayrı kalır. [Resmi Valkey image'ı](https://hub.docker.com/r/valkey/valkey/) · [Valkey veri dosyası uyumluluğu](https://valkey.io/topics/migration/)
- Mevcut session hash modeli, `HSETEX … EXAT … FIELDS` kullanan Lua ve client paketleriyle uyumlu olmalıdır. DB 0 üzerindeki üç mantıksal store, bağımsız client ayarlarıyla ayrı ve ortak endpoint'lerde çalışır. Test cleaner izole test servislerinde kullanılır. [Valkey HSETEX](https://valkey.io/commands/hsetex/)

### Eylem Planı

- [x] **1. [Proje]** Lokal Compose ve CI/E2E servislerini `valkey/valkey:9.1.5-alpine3.25` digest'ine geçir, ayrı session/rate-limit volume'larını tanımla ve lokal AOF'u kapat.
    - **Doğrulama:** Mevcut Redis volume'ları korunmalı, son Compose ayarında AOF kapalı olmalı.
    - **Yapılanlar:** Valkey `9.1.5-alpine3.25` image pin'i Compose ve CI/E2E'ye eklendi; ayrı volume'lar tanımlandı ve AOF'un kapalı olduğu doğrulandı.

- [x] **2. [Lokal]** `HSETEX` Lua betiklerini, üç mantıksal store'u, unit ve E2E testlerini doğrula.
    - **Doğrulama:** Unit ve E2E testleri Valkey üzerinde geçmeli.
    - **Yapılanlar:** `1.953` unit testi geçti; AOF açık ilk Valkey provasında `553` E2E testi ve ortak endpoint ile seçilen `160` E2E testi geçti (`1` S3 testi atlandı); AOF kapalı son ayarla E2E doğrulaması CI pipeline'ına devredildi.

---

## [x] 13. Initial Root Provisioning

### Ön Koşul

Mevcut admin davet ve permission-management akışları çalışır durumda olmalıdır.

**İlgili issue:** [#9 — Establish controlled root account provisioning and recovery](https://github.com/ersinware/nestjs-skeleton/issues/9) (yalnızca initial provisioning).

### Özet

NestJS API startup'ında zorunlu `INITIAL_ROOT_EMAIL` ortam değişkeni okunur; kayıtlı root/admin yoksa tek seferlik, atomik ve eşzamanlı startup'lara dayanıklı ilk root admin davet akışı çalıştırılır.

### Amaç

Manuel veritabanı müdahalesi olmadan ilk production kurulumunda tekil root yöneticisini güvenli ve denetlenebilir biçimde oluşturmak.

### Kazanım

Single-root invariant'ını koruyan, idempotent, audit'li ve aktivasyon gerektiren başlangıç root provisioning mekanizması.

### Teknik Kararlar

- Veritabanı hazırlığı tamamlandıktan sonra NestJS API startup'ında root e-posta adresini zorunlu `INITIAL_ROOT_EMAIL` ortam değişkeninden al. Adres eksik, boş veya geçersizse API başlangıcı başarısız olur. Adres admin hesaplarında kayıtlı değilse mevcut admin davet akışıyla yalnızca bu adrese davet gönder. [Deployment Plan, bölüm 3.2](2-deployment.md)
- Adres zaten bir admin hesabına kayıtlıysa, aktivasyon durumu ve izinleri ne olursa olsun, davet gönderme ve hesabı değiştirme. Eşzamanlı startup'larda aynı adres için tek davet oluşturulmasını sağla ve single-root invariant'ını koru.
- Root marker'ı ve tüm admin izinlerini hesap oluşturulurken, davet işiyle aynı transaction'da kaydet. Başka bir hesap zaten root ise transaction geri alınır ve API başlangıcı devam eder. Root hesabının giriş yapabilmesi için davet aktivasyonu tamamlanmalı. Root yetkisi normal permission-management API'leriyle verilememeli.
- Başarılı provisioning işlemini hassas veri içermeden audit et. Root recovery kapsam dışıdır.

### Eylem Planı

- [x] **1. [Proje]** `INITIAL_ROOT_EMAIL` doğrulaması, atomik single-root startup provisioning ve audit kaydını geliştir.
    - **Doğrulama:** Kayıtsız adrese tek davet gönderilmeli, kayıtlı adrese davet gönderilmemeli, eşzamanlı startup'larda davet tekrarlanmamalı ve aktivasyon çalışmalı.
    - **Yapılanlar:** Initial root provisioning geliştirildi ve tüm pozitif/negatif/eşzamanlılık senaryoları lokal olarak doğrulandı.

---

## [x] 14. Branch Management ve Protection

### Ön Koşul

Bölüm 1–13 kapsamındaki proje hazırlıkları tamamlanmış olmalıdır.

### Özet

`development` ve `main` branch akışı tanımlanır; her iki branch için doğrudan push, force push ve silmeyi engelleyen GitHub Repository Rulesets kuralları etkinleştirilir.

### Amaç

Korunan branch'lere yalnızca PR ve inceleme/CI süreci üzerinden kod girmesini güvence altına alarak sonraki otomatik production deployment hattını korumak.

### Kazanım

Remote üzerinde hazır `development` / `main` branch'leri ve aktif Repository Rulesets korumaları.

### Teknik Kararlar

#### Branch Akışı

- Akış: herhangi bir çalışma branch'i → PR → `development` → lokal doğrulama → PR → `main` → başarılı CI. İlk API yayını manuel başlatılır. Sonraki production yayınlarını deployment workflow’u yürütür. Çalışma branch'leri için isim veya prefix zorunluluğu yoktur.
- `development` sürümünü production image ile lokal ortamda ayağa kaldır; ortak `npm run db:migrate:init` komutu ve gerekli servislerle doğrula. İnceleme tamamlanmadan `main` PR'ını merge etme.
- İlk AWS yayını, operatör migration ve grant işlemlerini tamamladıktan sonra aynı `main` commit’i için manuel deployment ile başlar. Sonraki production deploy’lar release kapsamındaki `main` push’u ve başarılı CI sonrasında otomatiktir. Deployment için manuel tetikleme de `main` ile sınırlıdır. PR ve manuel CI çalışmaları AWS’ye deploy etmez.
- AWS kaynakları, GitHub production Environment, OIDC deployment yetkileri, deployment workflow implementasyonu ve Terraform bu planın kapsamı dışındadır.

#### Development Branch Oluşturma

- Branch korumaları etkinleştirilmeden ve diğer proje hazırlıkları tamamlandıktan sonra güncel `main` branch'inden `development` branch'ini oluştur ve remote repository'ye push et. Branch zaten mevcutsa üzerine yazma; mevcut durumunu doğrula.

#### Repository Rulesets

- `main` ve `development` için Repository Rulesets ile PR ve konuşmaların çözümlenmesini zorunlu kıl. Doğrudan push, force push ve branch silmeyi engelle. Kuralları yöneticiler dahil herkese uygula. Diğer branch'lerde doğrudan push serbest; branch isimlendirme kısıtlaması yok. Tek geliştiricili çalışma nedeniyle bağımsız reviewer onayı zorunlu değil. CI sonuçlarını değerlendirip lokal inceleme sonrası manuel PR merge kullan. GitHub planının ruleset desteğini doğrula; gerekirse eşdeğer Branch Protection Rules kullan.

### Eylem Planı

- [x] **1. [Cloud / Harici]** Güncel `main` branch'inden `development` branch'ini oluşturup remote repository'ye push et.
    - **Doğrulama:** Her iki branch remote repository'de hazır olmalı.
    - **Yapılanlar:** `development` branch'i oluşturuldu ve remote repository'de doğrulandı.

- [x] **2. [Cloud / Harici]** `main` ve `development` için Repository Rulesets kurallarını (PR zorunluluğu, konuşma çözümleme, doğrudan/force push ve silme engeli; yöneticiler dahil) etkinleştir.
    - **Doğrulama:** İki branch'te doğrudan push engellenmeli; yalnızca dokümantasyon değişen PR'lar CI sonucu beklemeden merge edilebilmeli.
    - **Yapılanlar:** `main` ve `development` Repository Rulesets kuralları etkinleştirildi ve doğrulandı.
