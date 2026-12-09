# Deployment Preparation Plan

**Proje:** `nestjs-skeleton`  
**Kapsam:** İlk AWS deployment'ından önce repository'de tamamlanacak hazırlıklar.

Açık iş paketleri kolaydan zora sıralanmıştır. Önkoşulu olan işler, zorluk seviyesinden bağımsız olarak önkoşulundan sonra gelir. 14. bölüm GitHub üzerinde uygulanır.

| İş paketi                                                                                              | Zorluk   | Önkoşul            |
| ------------------------------------------------------------------------------------------------------ | -------- | ------------------ |
| [8. pg-boss provisioning ve ortak migration komutu](#8-pg-boss-provisioning-ve-ortak-migration-komutu) | Zor      | 3                  |
| [9. PostgreSQL rolleri ve bootstrap](#9-postgresql-rolleri-ve-bootstrap)                               | Zor      | 8                  |
| [12. Redis sürümü ve ElastiCache uyumluluğu](#12-redis-sürümü-ve-elasticache-uyumluluğu)               | Zor      | —                  |
| [13. Initial Root Provisioning](#13-initial-root-provisioning)                                         | Zor      | 10                 |
| [14. Branch Management ve Protection](#14-branch-management-ve-protection)                             | Son adım | Proje hazırlıkları |

**PostgreSQL çalışma sırası:** Engine ve image pin'leri → ilk Drizzle migration'ı ve statik CI kontrolü → ortak migration komutu → rol ve grant hazırlığı → runtime ve E2E geçişi → migration image. AWS’de ilk sıra: lokal Terraform ile altyapı, imajlar ve task revision’ı → CloudShell’de rol SQL’i ve parolalar → ECS konsolunda ilk Migration task’ı → CloudShell’de grant SQL’i → GitHub Actions üzerinden aynı commit’in ilk API yayını. [Deployment Plan, bölüm 3.2](2-deployment.md#32-postgresql-erişimi-ve-migration-taskı)

## 1. Container Health Check

**Durum: Tamamlandı.**

- Production `Dockerfile` health check'i `/api/health/live` kullanır. Ayarlar `interval=30s`, `timeout=10s`, `start-period=5s` ve `retries=3`.
- `/api/health/live` bağımlılık kontrolü yapmadan `204 No Content` döndürür.

## 2. PostgreSQL sürümü

**Durum: Tamamlandı.**

- PostgreSQL `18.7`, RDS for PostgreSQL için GA. `eu-north-1` bölgesindeki `db.c6gd.medium` Multi-AZ DB Cluster kombinasyonu 6 Aralık 2026 tarihli RDS API sorgusuyla doğrulandı. [AWS RDS sürüm takvimi](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-release-calendar.html) · [Deployment Plan, bölüm 2.4](2-deployment.md#24-postgresql)
- Lokal Docker Compose ve CI/E2E aynı `18.7-alpine3.23` etiketi ve çok platformlu digest'i kullanır. Geçici bir volume'da `18.4` ile yazılan veri `18.7` ile okundu. Mevcut lokal volume korundu. [PostgreSQL 18.7 yükseltme notları](https://www.postgresql.org/docs/release/18.7/)
- İzole `18.7` servisinde TCP üzerinden mevcut SCRAM parola doğrulaması, `drizzle:push`, pg-boss `migrate` ve `doctor` ile uygulamanın E2E paketi doğrulandı. 552 test geçti, 1 test atlandı.1

## 3. Drizzle başlangıç migration'ı ve CI kontrolü

**Durum: Tamamlandı.**

- [İlk migration](../../drizzle/0000_mushy_imperial_guard.sql) ve Drizzle metadata'sı uygulama schema tanımlarından üretildi. Boş ve izole PostgreSQL 18.7'de migration uygulandı. İkinci çalıştırmada yeni migration kaydı oluşmadı. Mevcut lokal veritabanları için geçiş [bölüm 10'da](#10-runtime-ve-e2e-geçişi) ele alınır.
- `quality.yml`, çalışan bir PostgreSQL servisine ihtiyaç duymadan test `DATABASE_URL` değeriyle `drizzle:check` ve `drizzle:generate:check` çalıştırır. `pipeline.yml` push ve pull request için `drizzle/**` değişikliklerini kapsar.
- `drizzle:check` Drizzle migration geçmişini denetler. `drizzle:generate:check`, `drizzle:generate` çalıştırır ve `drizzle/` altında yeni veya değişmiş dosya oluştuğunda ya da Drizzle son snapshot ile uyumu teyit edemediğinde başarısız olur. pg-boss schema geçmişi kendi paketinde kalır.

## 4. Lokal dizin yapısı ve ignore kuralları

**Durum: Tamamlandı.**

`local`, geliştiricinin bilgisayarındaki çalışma ortamını; `development`, değişikliklerin entegre edildiği Git branch'ini; `production`, ilk ve tek AWS deployment ortamını; `test` ise izole test ortamını ifade eder. AWS development ortamı şimdilik oluşturulmaz. Lokal doğrulamada production-grade image ve ortak migration akışı kullanılır. İleride eklenecek AWS development ortamı aynı image yapısını ve uygulama davranışını kullanacak; altyapı, configuration ve kimlik bilgileri ayrı olacak.

Lokal dosyalar ve ortak altyapı yapılandırması:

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

Lokal API için kökteki `.env.example` dosyasını `local/.env` olarak kopyala. Compose, hostta çalışan uygulama ve Drizzle bu dosyayı kullanır. `.env.test` izole test ortamına aittir.

- [Lokal PostgreSQL hazırlığını](../../local/README.md) tamamla. Watch modu için `npm run docker:dev:build` ve `npm run docker:dev:up` komutlarını kullan. Production image provası için `npm run docker:prod:build` ve `npm run docker:prod:up` komutlarını kullan.
- Telemetry için `local/otel-collector/.env.example` dosyasını aynı dizinde `.env` olarak kopyala ve ilgili `docker:dev:telemetry:up` veya `docker:prod:telemetry:up` komutunu çalıştır.
- Lokal migration için repository kökünden `npm run build`, ardından `npm run db:migrate:init` çalıştır. Test veritabanı için migration komutunu `NODE_ENV=test` ile çalıştır.
- Doğrudan Compose kullanırken repository kökünden `docker compose --project-directory . --env-file local/.env -f local/docker-compose.yml -f local/docker-compose.dev.yml` ile başla. Proje dizini ayarı, göreli yolları ve mevcut Compose proje/volume adlarını korur.

### Dizin ve erişim kuralları

- Lokal çalışma ortamına özgü Compose, environment ve destekleyici configuration/script dosyalarını kök `local/` altında düzenle. `docker/local/` veya `docker/otel-collector/local/` oluşturma. `docker/` altında yalnızca deployment image'ları ve ortak configuration dosyalarını tut.
- Lokal Compose ve CI/E2E, `script/seaweedfs/` altındaki ortak configuration ve setup script'ini kendi bucket'ları için kullanır. Test kodu ve test yardımcıları `test/` altında kalır. Lokal API, Collector ve test ortamı kendi environment dosyalarını kullanır.
- Kök dizindeki `.env.observability` ve `.env.observability.example` dosyalarını `local/otel-collector/.env` ve `local/otel-collector/.env.example` olarak taşı. Lokal Docker host log overlay'ini `local/otel-collector/docker-logs.yml` konumuna taşı. Compose `env_file` ve mount yollarını güncelle; Collector kimlik bilgilerine yalnız Collector erişebilsin. Eski dosya referanslarını kaldır.
- Taşınan dosyalara ait npm script'lerini, Compose build context, `env_file`, interpolation ve volume mount yollarını, lokal environment yükleme mekanizmasını ve ilgili dokümantasyonu güncelle. Compose dosyalarındaki göreli yolları yeni konuma göre çözümle; root Dockerfile ve ortak configuration erişimini koru. CI path filtrelerini yeni dosya yollarına göre güncelle.
- Compose dev/prod varyantları yalnızca lokal kaynak kodu ile çalışma ve production image rehearsal modlarını ifade eder; AWS development/production deployment configuration'ı olarak kullanılmaz. Migration komutunun lokal çalışmasını bozma.
- API container'ına yalnızca gerekli dosyaları ve kendi runtime kimlik bilgilerini erişilebilir kıl; geniş bind mount'ların Collector, migration, test cleanup veya altyapı kimlik bilgilerini açığa çıkarmadığını doğrula. Mevcut lokal veri volume'larını koru; Compose dosyalarının taşınmasıyla project/volume isimlerinin istemeden değişmesini engelle.

### Lokal ve CI/E2E Configuration Sadeleştirmesi

- Lokal Compose ve test servislerinde işlevsel çalışma veya test için gerekli olmayan tuning ayarlarını kaldır. Kullanılmayan volume, environment variable ve configuration referanslarını temizle; mevcut kullanıcı verilerini silme.
- Redis için özel `maxmemory`, eviction policy, bellek rezervi ve persistence tuning ayarlarını yalnızca doğrulanan davranış gerektiriyorsa kullan. CI/E2E pipeline'ında production Parameter Group benzeri ayrıntılı configuration oluşturma.
- Lokal Compose ortak Collector yapılandırmasını kullanır. Disk tabanlı gönderim kuyruğu ve Docker log okuma konumu mevcut `otel_collector_data` volume'unda saklanır. CI'da telemetry servisini test gerektirmedikçe başlatma.
- Engine uyumluluğu, PostgreSQL least privilege ve parola doğrulaması, ortak migration/provisioning, Redis namespace ayrımı ve test determinizmi gereksinimlerini koru. Test servislerinde doğrulanan davranışın gerektirdiği ayarları kullan.
- Production kaynak kapasitesi, eviction, connection pool tuning ve telemetry retry/buffering/storage ayrıntılarını Deployment Plan'da ([PostgreSQL](2-deployment.md#24-postgresql), [Redis](2-deployment.md#25-redis), [connection pool](2-deployment.md#database-connection-pool) ve [telemetry](2-deployment.md#42-telemetry-configuration)) belirle ve AWS deployment aşamasında uygula. Onaylanmış production mimari kararlarını değiştirme.

### Git ve Docker ignore kuralları

- Repository'nin `.gitignore`, root `.dockerignore` ve bağımsız image build context'lerine ait `.dockerignore` dosyalarını yeni dizin yapısı ve gerçek kullanım üzerinden gözden geçir. Tekrarlanan, eski veya gereksiz kuralları kaldır; ignore kurallarını yalnızca gerçekten gerekli dosya ve dizinlerle sınırla.
- Gerçek `.env` dosyalarını, secret ve private key'leri Git ve Docker build context'lerinden hariç tut. Secret içermeyen `.env.example`, `.env.test` ve `local/otel-collector/.env.example` Git'te tutulur. Root Docker build context'i `.env.*` dosyalarını ve `local/` dizinini dışarıda bırakır.
- Her Docker build context'ini bağımsız değerlendir. Root context'te `script/`, `docker/` ve `local/` dizinlerini dışarıda tut. `drizzle/` istisnasını bölüm 11'de ekle. Sidecar context kurallarını ilgili imajın yapılandırmasıyla birlikte tanımla.
- `git check-ignore` ile gerekli ignore/exception davranışlarını, Docker build ile gerekli dosyaların erişilebilirliğini ve hassas dosyaların build context/image dışında kaldığını doğrula. Ignore kurallarının önceden track edilen secret'ları Git geçmişinden kaldırmadığını dikkate al.

Compose'un dört kombinasyonu aynı proje ve veri volume adlarını çözümler. API dosya mount'ları watch modu için gereken salt okunur kaynak kodu ve build configuration ile sınırlıdır. Geliştirme ve production image build'leri tamamlandı. Git ignore kuralları, build context ve image içeriği doğrulandı. Redis session ve rate-limit volume'ları AOF kullanır. Collector, trace, metric ve Docker loglarını geçici bir OTLP hedefine iletti. Lokal migration, Redis AOF uyumluluğu ve SeaweedFS bucket kurulumu izole servislerle doğrulandı.

## 5. OpenTelemetry Collector image

**Durum: Tamamlandı.** İmaj `linux/amd64` ve `linux/arm64` için derlendi. Her iki imajda non-root kullanıcı, disk kuyruğu dizininin sahipliği ve imaja alınan yapılandırma doğrulandı. Yerel testte sidecar trace ve metric, Docker overlay'i ile çalışan Collector ise ayrıca log iletti. ECS task yapılandırması ve Grafana Cloud bağlantısı deployment aşamasında doğrulanır.

Ortak configuration'ı `docker/otel-collector/` altında tut; lokal çalışma ortamına özgü dosyaları kök `local/` dizininde ayır (bölüm 4).

- Collector build context'ine ayrı `.dockerignore` ekle. Lokal environment dosyaları ve log overlay'i build context dışında kalsın.
- `docker/otel-collector/config.yml`: Lokal Compose ve AWS Collector için ortak OTLP receiver, metrics/traces pipeline ve exporter yapılandırması. Ortak disk kuyruğu, retry ve memory limiter ayarlarını bu dosyada tut. AWS dağıtımında hedef kapasite ve dayanıklılık değerlerini deployment planına göre uygula.
- `local/otel-collector/docker-logs.yml`: Yalnızca lokal Docker host log collection overlay'i. Local Docker Compose, ortak configuration ve overlay'i volume mount ile kullansın.
- `docker/otel-collector/Dockerfile`: Ortak configuration'ı image'a dahil et; lokal overlay'i dahil etme. Build context olarak `docker/otel-collector/` dizinini kullan. Production deployment ve ileride eklenecek AWS development ortamı için aynı Dockerfile ve image yapısını kullan; ayrı `development/` veya `production/` build dizinleri oluşturma.
- Listen address, Grafana endpoint'i ve kimlik bilgileri gibi ortama özgü değerleri environment variable üzerinden sağla. Gereksiz configuration kopyaları oluşturma; ayrı overlay yalnızca gerçek bir ortam farkı gerektiğinde ekle.
- Collector'ı NestJS ile aynı ECS task içerisinde bağımsız sidecar olarak çalışmaya hazırla. Image build ile ARM64 ve AMD64 uyumluluğunu doğrula. Base image digest pinning ve non-root execution gereksinimlerini sağla.
- OTLP/HTTP üzerinden metrics ve traces alarak Grafana Cloud'a ileten mevcut pipeline'ı koru. Docker Compose log overlay'ini (`local/otel-collector/docker-logs.yml`) yalnızca lokal ortamda kullan; production image'a dahil etme.
- Production image ve configuration yapısını deployment aşamasında disk-backed queue, memory limiter ve retry ayarları uygulanabilecek şekilde hazırla.
- Grafana kimlik bilgilerini runtime configuration üzerinden al; image'a dahil etme.

### Ortak Telemetry Delivery Politikası

Bu politika AWS deployment ortamları için geçerlidir; lokal ve CI/E2E ortamlarında aynı dayanıklılık ayarlarını uygulama zorunluluğu yoktur. Aşağıdaki onaylanmış ilkeleri Deployment Plan kapsamında ayrıntılandır ve uygula. Ortak değerleri `agent/observability.md` içinde belgele; production Collector ve Fluent Bit configuration'larını tutarlı tut.

- **Buffering:** Disk-backed queue kullan; disk ve RAM tüketimini sınırla. Buffer kapasitesini telemetry hacmi ve hedef kesinti toleransına göre deployment aşamasında belirle; bileşenlerin farklı kapasite birimlerini dikkate al.
- **Retry:** Retry edilebilir export hatalarında süre/adet sınırı uygulama. Exponential backoff ve jitter kullan.

| Ortak değer                      | OTel Collector         | Fluent Bit              |
| -------------------------------- | ---------------------- | ----------------------- |
| Retry sınırı: yok                | `max_elapsed_time: 0s` | `Retry_Limit no_limits` |
| Başlangıç/base: 1 s              | `initial_interval: 1s` | `scheduler.base 1`      |
| Nominal backoff üst sınırı: 30 s | `max_interval: 30s`    | `scheduler.cap 30`      |

Aynı parametre değerlerini tüm forwarding pipeline'larında kullan; farklı jitter algoritmaları ve sunucu retry talimatları nedeniyle gerçek bekleme sürelerinin birebir aynı olmasını bekleme.

- **Failure handling:** Retry edilemeyen hataları sınırsız retry kapsamına alma. Export failure, retry, buffer saturation ve dropped telemetry sinyallerini izlenebilir kıl. Telemetry kesintisi uygulama trafiğini engellememeli.
- **Shutdown:** Native graceful shutdown ve best-effort backlog flush mekanizmalarını kullan; custom flush mekanizması geliştirme. Bekleyen telemetry verilerini tanınan kapanış süresi içinde göndermeyi dene; tüm backlog'un teslim edilmesini garanti etme ve kapanışı süresiz engelleme.
    - **OpenTelemetry SDK:** `src/tracing.ts` içindeki `otelSDK.shutdown()` çağrısını koru; SDK shutdown işleminin uygulama kapanışıyla koordinasyonunu sağla.
    - **OpenTelemetry Collector:** Yerleşik `SIGTERM` / graceful shutdown mekanizmasını kullan; persistent backlog'un tamamının gönderileceğini varsayma.
    - **Fluent Bit:** `[SERVICE]` altında `Grace` ve `storage.backlog.flush_on_shutdown on` ayarlarını kullan. Kapanış süresini deployment aşamasında belirle.
    - **ECS (deployment aşaması):** NestJS'in sidecar'lardan önce kapanmasını sağlayan container shutdown ordering'i yapılandır; `stopTimeout` değerlerini bileşenlerin kapanış süreleriyle uyumlu belirle (Fluent Bit için `stopTimeout > Grace`).
- **Storage:** Fargate'te task-local ephemeral storage kullan. Task silindiğinde gönderilmemiş veri kaybı kabul edilir. EFS, S3 arşivi ve harici durable queue kullanılmaz. Buffer dolduğunda, veri queue'ya alınamadığında veya retry edilemeyen hatalarda veri kaybı mümkündür.

Bu politika telemetry forwarding katmanına aittir; uygulama/business retry davranışını değiştirme. Diğer telemetry exporter'larında (varsa) aynı ilkeleri destekledikleri ölçüde uygula ve sınırlamalarını belgele; SDK seviyesinde sınırsız retry veya disk buffering varsayma.

## 6. FireLens ve Fluent Bit

**Durum: Tamamlandı.** `docker/fluent-bit/` altındaki non-root log-router image'ı `linux/arm64` ve `linux/amd64` için derlendi. Yerel Unix socket ve HTTPS Loki alıcısıyla Pino trace alanları, parçalı kayıtların birleştirilmesi ve stderr iletimi AMD64 üzerinde doğrulandı.

- FireLens için parser ve Loki output hazır. Grafana kimlik bilgileri runtime'da sağlanır.
- ECS task bağlantısı, production filesystem buffering, retry ve canlı Grafana Cloud doğrulaması [Deployment Plan, bölüm 4.2](2-deployment.md#fluent-bit--firelens) kapsamında yapılır.

## 7. CI tetikleyicileri

**Durum: Tamamlandı.** [Pipeline](../../.github/workflows/pipeline.yml), mevcut `paths` filtreleriyle `main` ve `development` push'larında ve bu branch'leri hedefleyen PR'larda otomatik çalışır. Yalnızca dokümantasyon ve örnek ortam dosyası değiştiğinde otomatik workflow atlanır. Her branch'te manuel tam CI çalıştırılabilir.

CI sonuçlarını merge yetkisine sahip kişi değerlendirir. Dokümantasyon ve SDK yayını, başarılı CI sonrası `main` push'larında ve `main` üzerindeki manuel çalıştırmalarda yapılır. Otomatik AWS production deployment, dağıtılacak kaynak revizyonu için başarılı CI gerektirir ve release kapsamındaki `main` push'unda çalışır.

## 8. pg-boss provisioning ve ortak migration komutu

**Durum: Tamamlandı.** Ortak komut, izole PostgreSQL 18.7 üzerinde lokal ve CI bağlantı ayarlarıyla ikişer kez doğrulandı. Queue ayarları reconcile edildi ve bekleyen job korundu. Runtime ve CI geçişi bölüm 10'da.

- Bağımsız TypeScript CLI entrypoint ve `pg-boss:provision` npm komutu oluştur.
- Ortak queue tanımlarını ve mevcut `provisionJobQueue()` fonksiyonunu yeniden kullan. Queue tanımlarını consumer instance'larından bağımsız erişilebilir kıl; tekrar tanımlama.
- DLQ/redrive ve feature queue'larını bağımlılık sırasına göre oluştur. Retry, dead-letter ve notification ayarlarını reconcile et; immutable ayarları doğrula.
- Komutu idempotent yap. Worker başlatma, job tüketme veya mevcut job'ları silme. Kaynakları kapat ve hata durumunda non-zero exit code döndür.

### Ortak komut

Local development, local E2E, CI/E2E ve AWS ortamlarında aynı `npm run db:migrate:init` komutunu kullan. Bu komut, bağlantıyı hazırlayıp ortak schema migration ve queue provisioning adımlarını çalıştırır:

1. `npm run drizzle:migrate` — Repository'deki uygulama migration'larını uygula.
2. `npm run pg-boss:migrate` — pg-boss schema migration'larını uygula.
3. `npm run pg-boss:provision` — Uygulama kuyruklarını hazırla. Önceki runtime migration'larından yarım kalmış pg-boss arka plan işi varsa işlemi durdur.

`pg-boss:doctor` CI'da E2E veritabanına migration uygulandıktan sonra çalışır. Operatör, AWS'de şema farkı şüphesinde komutu elle çalıştırabilir.

- `db:migrate:init` ve `pg-boss:provision`, Nest build çıktısından çalışır.
- Tüm alt komutları aynı writer ve kimliğe yönlendir. Uygulama ve Drizzle için kullanılan `DATABASE_URL` değerini, pg-boss CLI'ın beklediği `PGBOSS_DATABASE_URL` değerine ortak komutta bağla. Lokal ve CI'da bütün adımların aynı veritabanına bağlandığını doğrula; host üzerinde çalışırken Drizzle'ın mevcut Compose hostname çözümünü hesaba kat.
- Herhangi bir adım hata verirse komut non-zero dönsün. İzole PostgreSQL üzerinde akışı iki kez çalıştırıp migration ve queue provisioning'in tekrar çalıştırılabildiğini doğrula. Runtime ve CI geçişini bölüm 10'da birlikte yap.
- AWS Migration task'ı bağlantı için `app_migration` kimliğini, geçici E2E veritabanları kendi PostgreSQL servis hesabını kullanır. Migration ve queue değişikliklerinin rolling deployment ve rollback sırasında önceki uygulama sürümüyle uyumunu koru. Initial root bu komutun dışında kalır.

## 9. PostgreSQL rolleri ve bootstrap

- `app_migration` uygulama ve pg-boss schema migration'ları ile queue provisioning için gerekli yetkilere sahip olur.
- `app_runtime` uygulama işlemleri, transaction, job yayınlama, tüketim ve pg-boss bakımı için gerekli minimum yetkilere sahip olur. Database owner, superuser ve DDL yetkisi verilmez.
- `app_replica` yalnız gerekli schema ve nesneleri okuyabilir.

### Pre-deployment adımları

1. **Ortak migration komutunun kapsamını koru.** `npm run db:migrate:init` verilen writer bağlantısıyla Drizzle ve pg-boss migration'larını uygular ve uygulama kuyruklarını hazırlar. Rol oluşturma ve yetki yönetimi AWS'deki manuel `psql` işlemine aittir.
2. **Operatörün çalıştıracağı PostgreSQL SQL'ini hazırla.** [Operatör kılavuzundaki](postgresql/README.md) ilk SQL dosyası rol, bağlantı ve veritabanı düzeyindeki varsayılan yetkileri kurar. İkinci dosya ilk migration'ın oluşturduğu nesnelerin grant'lerini ve audit şemasının varsayılan yetkilerini uygular. Audit yazımı append-only kalır. `app_replica` yalnız kullandığı read model tablolarını okur. pg-boss job işlemleri ve veri bakımı runtime'da, kuyruk tanımı ve DDL migration rolünde kalır. SQL tekrar uygulandığında mevcut parolalar ve veriler korunur. [PostgreSQL varsayılan yetkileri](https://www.postgresql.org/docs/18/sql-alterdefaultprivileges.html)
3. **Mevcut bağlantı değişkenlerini kullan.** AWS API için `DATABASE_URL` writer'da `app_runtime`, reader kullanıldığında `DATABASE_REPLICA_URL` reader'da `app_replica` olur. Migration task'ının `DATABASE_URL` değeri writer'da `app_migration` kullanır. Lokal geliştirme mevcut PostgreSQL servis hesabını kullanabilir. Lokal test ve CI geçici PostgreSQL container'ının mevcut kullanıcısıyla çalışır.
4. **SQL yetkilerini izole PostgreSQL'de bir kez doğrula.** Operatör adımlarını parola doğrulamalı geçici bir instance'ta el ile uygula. Runtime'ın gerekli uygulama ve pg-boss işlemlerini yapabildiğini, runtime DDL ve reader yazma işlemlerinin reddedildiğini ve reader'ın yalnız izinli nesneleri okuyabildiğini kontrol et. Normal lokal başlangıç ve CI/E2E, mevcut PostgreSQL servis hesabıyla devam eder.

İzole PostgreSQL 18.7'de operatör SQL'i ve `db:migrate:init` akışı doğrulandı. Runtime transaction ve pg-boss işleme, redrive ve bakım kontrolleri geçti. Runtime DDL, audit güncelleme ve silme, replica yazma ve kapsam dışı okumalar reddedildi. SQL ve migration tekrarında mevcut parolalar ve kayıtlar korundu.

NestJS başlangıcı ve normal E2E geçişi [bölüm 10'da](#10-runtime-ve-e2e-geçişi). Üretim rolleri, ilk AWS deployment'ında yetkili operatör tarafından RDS üzerinde oluşturulur. [Deployment Plan, bölüm 2.4](2-deployment.md#24-postgresql) · [Bölüm 3.2](2-deployment.md#32-postgresql-erişimi-ve-migration-taskı)

## 10. Runtime ve E2E geçişi

**Durum: Tamamlandı.**

- Tüm ortamlarda runtime schema migration, queue oluşturma ve configuration değiştirme işlemlerini kaldır; pg-boss client'ında `migrate: false` kullan. Queue varlığını ve uyumluluğunu doğruladıktan sonra worker'ları başlat; uyumsuzlukta startup başarısız olsun. Ortama göre otomatik provisioning istisnası oluşturma.
- E2E test altyapısında testler arası cleanup sırasında migration geçmişini ve provision edilmiş uygulama queue tanımlarını koru; yalnızca senaryo verilerini ve job'ları temizle. Test senaryosuna özgü geçici kaynakların yönetimini ortak uygulama provisioning'inden ayrı tut.
- Bölüm 9'daki izole rol doğrulamasında NestJS'i `app_runtime` ile başlat. Normal lokal geliştirmede mevcut servis hesabını kullan.
- Lokal geliştirmede ve production image provasında migration ve queue provisioning komutunu host üzerinde çalıştır. Migration image'ı AWS task'larında kullanılır.
- Lokal E2E ve CI, tek kullanımlık PostgreSQL servisinin mevcut kullanıcısıyla migration, queue provisioning, uygulama ve test cleanup işlemlerini yürütür. Bu akıştan rol bootstrap'ını ve production grant adımını çıkar. `e2e-test.yml` içindeki `drizzle:push -- --force` adımını `npm run db:migrate:init` ile değiştir. Migration ve provisioning başarılı olunca E2E ve dinamik contract testlerini başlat.
- `.env.test` ve test helper'ları izole test servisinin tek hesabını kullanır. İlgili unit/E2E testlerini güncelle.
- İlk Drizzle migration'ından önce `drizzle:push` ile hazırlanmış lokal veritabanlarında [veriyi koruyan baseline adımlarını](../../local/README.md#adopt-the-initial-migration-on-a-database-created-with-drizzlepush) uygula.

Geçici PostgreSQL 18.7 üzerinde CI akışı `db:migrate:init` ve `pg-boss:doctor` sonrasında 552 E2E testini geçti. Bir test atlandı. Test sonrasında migration geçmişi ve 21 uygulama kuyruğunun tanımları korundu. Lokal baseline provasında mevcut veri korundu ve şema farkı varken migration kaydı yazılmadı.

## 11. Migration image

**Durum: Tamamlandı.**

- Root `Dockerfile` içinde Drizzle ve pg-boss araçlarını, migration dosyalarını ve CLI build çıktısını içeren ayrı Docker build target hazırla. Root `.dockerignore` içinde migration girdilerine izin ver. Operatör SQL'i, secret'lar ve environment dosyaları build context dışında kalır.
- Migration task'ı `npm run db:migrate:init` ile başlar. Production uygulama image'ı ile migration image'ını aynı kaynak revizyonundan üret. İzole PostgreSQL ile migration giriş noktasını ve uygulamanın kısıtlı runtime rolüyle başlangıcını doğrula. AWS Migration task definition'ı deployment aşamasına aittir.
- NestJS production ve migration image'larını hedef `linux/arm64` için native veya emülasyonla build et ve çalıştıklarını doğrula.

Önceki lokal provada her iki imaj `linux/arm64` için derlendi. İzole PostgreSQL üzerinde operatör SQL'i ve migration çalıştırıldı. Tekrar çalıştırmada migration geçmişi ve kuyruk tanımları korundu. API `app_runtime` ile açıldı, readiness ve liveness `204` döndü ve Docker healthcheck komutu geçti.

## 12. Redis sürümü ve ElastiCache uyumluluğu

**Hedef:** Amazon ElastiCache for Redis OSS. Valkey kapsam dışıdır.

- Stockholm (`eu-north-1`) bölgesinde AWS tarafından production kullanımına sunulan en güncel stabil Redis OSS engine sürümünü hedefle. Planlanan sürüm `7.1` (upstream Redis `7.0` uyumluluğu); implementasyon öncesinde desteği yeniden doğrula.
- Mevcut Redis `8.6.3` kullanımını hedef engine ile uyumlu hale getir. Lokal ve CI/E2E için uyumlu upstream image sürümü ve digest'i pinle. AWS engine sürümüyle upstream Docker tag'inin birebir aynı olduğunu varsayma.
- `session.adapter.ts` içindeki `HSETEX` kullanımını hedef engine desteklemiyorsa değiştir. Per-session expiration, atomik registration/rotation, replay protection, revocation, fail-closed ve cleanup garantilerini koru. Alternatif storage modelini implementasyon sırasında belirle.
- Cache, session ve rate-limit mantıksal store ayrımını ve üç bağımsız client configuration'ını tüm ortamlarda koru. Store'ların aynı Redis endpoint'ine yönlendirilebilmesini sağla; `NODE_ENV` veya branch bazlı uygulama koşulları oluşturma.
- İlk AWS deployment yalnızca production ortamını kapsar: üç bağımsız Redis deployment'ı kullan; cache `allkeys-lru`, session ve rate limiting `noeviction`. İleride AWS development ortamı eklendiğinde tek Redis OSS deployment'ı ve üç mantıksal store ortak `noeviction` politikasını kullanacak. Lokal ve CI/E2E ortamında bağlantı topolojisi uyumluluğunu yalnızca gerekli işlevsel testlerle doğrula; AWS memory ve eviction ayarlarını bu ortamlara taşımayı zorunlu kılma. AWS development kaynaklarını şimdi oluşturma.
- Store'ları ortak DB 0 üzerinde çakışmayan key namespace'leriyle ayır. Cache, session ve rate-limit adapter'larının ve Lua script'lerinin kullandığı bütün key'leri, varsa Pub/Sub channel'larını ve test cleanup işlemlerini bu ayrıma göre doğrula. `SELECT` ile ayrı logical database'lere bağımlı olma.
- Tek Redis instance içinde `maxmemory` ve `maxmemory-policy` store bazında ayrılamaz. Gelecekteki AWS development ortamında paylaşılan kaynak kapasitesi, ortak hata alanı ve bellek dolduğunda `noeviction` nedeniyle yazma hataları kabul edilir; session ve rate-limit key'lerinin eviction ile silinmesine izin verme. Fiziksel Redis kaynaklarının yapılandırılması Terraform aşamasına aittir.
- İlk deployment'ta Redis için TLS, parola veya ACL kullanıcı grubu kullanma. Test cleanup işlemini test çalıştırmasına ayrılmış servislerle sınırla. AWS erişim sınırlarını Deployment Plan'daki security group kurallarıyla uygula.
- Mevcut `ioredis`, `redis` ve `@nestjs-redis/throttler-storage` paketlerini uyumluluk gerektirmedikçe değiştirme.
- Önce izole lokal ortamda, temiz Redis volume'larıyla unit ve E2E testlerini çalıştır. Mevcut veri volume'larını silme veya eski engine ile doğrudan açma. Yalnızca gerekli kaynak kodu değişikliklerini yap; testler başarılı olduğunda CI/E2E servislerini güncelle.

## 13. Initial Root Provisioning

**İlgili issue:** [#9 — Establish controlled root account provisioning and recovery](https://github.com/ersinware/nestjs-skeleton/issues/9) (yalnızca initial provisioning).

- [Deployment Plan'da onaylanan startup akışını](2-deployment.md#32-postgresql-erişimi-ve-migration-taskı) lokal olarak doğrula ve gerekli hazırlığı tamamla. Root yoksa açıkça belirtilen e-posta adresi için mevcut admin invitation ve activation akışını kullan. Bu akış, veritabanı hazırlığı tamamlanıp uygulama başladığında devreye girer.
- Root mevcutsa hesap oluşturma veya hesabı değiştirme. Eşzamanlı startup'larda single-root invariant'ını ve idempotency'yi koru.
- Aktivasyon tamamlandığında root marker ve admin hesabının taşıyabileceği tüm izinleri sağla. Root yetkisi normal permission-management API'leriyle verilememeli.
- Başarılı ve başarısız provisioning işlemlerini hassas veri içermeden audit et. Davet, aktivasyon, idempotency ve concurrency davranışlarını test et. Root recovery kapsam dışıdır.

## 14. Branch Management ve Protection

### Branch Akışı

- Akış: herhangi bir çalışma branch'i → PR → `development` → lokal doğrulama → PR → `main` → başarılı CI. İlk API yayını manuel başlatılır. Sonraki production yayınlarını deployment workflow’u yürütür. Çalışma branch'leri için isim veya prefix zorunluluğu yoktur.
- `development` sürümünü production image ile lokal ortamda ayağa kaldır; ortak `npm run db:migrate:init` komutu ve gerekli servislerle doğrula. İnceleme tamamlanmadan `main` PR'ını merge etme.
- İlk AWS yayını, operatör migration ve grant işlemlerini tamamladıktan sonra aynı `main` commit’i için manuel deployment ile başlar. Sonraki production deploy’lar release kapsamındaki `main` push’u ve başarılı CI sonrasında otomatiktir. Deployment için manuel tetikleme de `main` ile sınırlıdır. PR ve manuel CI çalışmaları AWS’ye deploy etmez.
- AWS kaynakları, GitHub production Environment, OIDC deployment yetkileri, deployment workflow implementasyonu ve Terraform bu planın kapsamı dışındadır.

### Development Branch Oluşturma

- Branch korumaları etkinleştirilmeden ve diğer proje hazırlıkları tamamlandıktan sonra güncel `main` branch'inden `development` branch'ini oluştur ve remote repository'ye push et. Branch zaten mevcutsa üzerine yazma; mevcut durumunu doğrula. Her iki branch'in remote repository'de hazır olduğunu doğrula.

### Repository Rulesets

- `main` ve `development` için Repository Rulesets ile PR ve konuşmaların çözümlenmesini zorunlu kıl. Doğrudan push, force push ve branch silmeyi engelle. Kuralları yöneticiler dahil herkese uygula. Diğer branch'lerde doğrudan push serbest; branch isimlendirme kısıtlaması yok. Tek geliştiricili çalışma nedeniyle bağımsız reviewer onayı zorunlu değil. CI sonuçlarını değerlendirip lokal inceleme sonrası manuel PR merge kullan. GitHub planının ruleset desteğini doğrula; gerekirse eşdeğer Branch Protection Rules kullan.
- Terraform aşamasından önce iki branch'te doğrudan push'un engellendiğini ve yalnızca dokümantasyon değişen PR'ların CI sonucu beklemeden merge edilebildiğini doğrula.

---

**Kapsam sınırı:** Terraform, AWS/IAM/SSM kaynakları, deployment pipeline implementasyonu, canlı ortam testleri, autoscaling/failover doğrulaması, monitoring ownership, resource sizing, load test ve ileri güvenlik geliştirmeleri sonraki aşamalara bırakılır. Mevcut environment variable ve AWS SDK credential provider chain altyapısı korunur.
