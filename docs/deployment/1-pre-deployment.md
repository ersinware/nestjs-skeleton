# Deployment Preparation Plan

**Proje:** `nestjs-skeleton`  
**Kapsam:** İlk AWS deployment'ından önce repository'de tamamlanacak hazırlıklar.

Açık iş paketleri kolaydan zora sıralanmıştır. Önkoşulu olan işler, zorluk seviyesinden bağımsız olarak önkoşulundan sonra gelir. 2–13 arasındaki her bölüm bir commit sınırıdır. 14. bölüm GitHub üzerinde uygulanır.

| İş paketi                                                                                              | Zorluk   | Önkoşul                                     |
| ------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------- |
| [6. FireLens ve Fluent Bit](#6-firelens-ve-fluent-bit)                                                 | Orta     | 5'teki ortak telemetry politikası           |
| [7. CI tetikleyicileri ve required status check](#7-ci-tetikleyicileri-ve-required-status-check)       | Orta     | 3, 4                                        |
| [8. pg-boss provisioning ve ortak migration komutu](#8-pg-boss-provisioning-ve-ortak-migration-komutu) | Zor      | 3                                           |
| [9. PostgreSQL rolleri ve bootstrap](#9-postgresql-rolleri-ve-bootstrap)                               | Zor      | 8                                           |
| [10. Runtime ve E2E geçişi](#10-runtime-ve-e2e-geçişi)                                                 | Zor      | 9                                           |
| [11. Migration image](#11-migration-image)                                                             | Orta     | 4, 10                                       |
| [12. Redis sürümü ve ElastiCache uyumluluğu](#12-redis-sürümü-ve-elasticache-uyumluluğu)               | Zor      | —                                           |
| [13. Initial Root Provisioning](#13-initial-root-provisioning)                                         | Zor      | 10                                          |
| [14. Branch Management ve Protection](#14-branch-management-ve-protection)                             | Son adım | Proje hazırlıkları ve 7'deki required check |

**PostgreSQL çalışma sırası:** Engine ve image pin'leri → ilk Drizzle migration'ı ve statik CI kontrolü → ortak migration komutu → rol ve grant hazırlığı → runtime ve E2E geçişi → migration image. AWS'de roller ilk deployment sırasında Database Bootstrap task'ıyla oluşturulur. [Deployment Plan, bölüm 3.2](2-deployment.md#32-database-bootstrap-ve-migration-taskları)

## 1. Container Health Check

**Durum: Tamamlandı.**

- Production `Dockerfile` health check'i `/api/health/live` kullanır. Ayarlar `interval=30s`, `timeout=10s`, `start-period=5s` ve `retries=3`.
- `/api/health/live` bağımlılık kontrolü yapmadan `204 No Content` döndürür.

## 2. PostgreSQL sürümü

**Durum: Tamamlandı.**

- PostgreSQL `18.7`, RDS for PostgreSQL için GA. `eu-north-1` bölgesindeki `db.c6gd.medium` Multi-AZ DB Cluster kombinasyonu 6 Aralık 2026 tarihli RDS API sorgusuyla doğrulandı. [AWS RDS sürüm takvimi](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-release-calendar.html) · [Deployment Plan, bölüm 2.4](2-deployment.md#24-postgresql)
- Lokal Docker Compose ve CI/E2E aynı `18.7-alpine3.23` etiketi ve çok platformlu digest'i kullanır. Geçici bir volume'da `18.4` ile yazılan veri `18.7` ile okundu. Mevcut lokal volume korundu. [PostgreSQL 18.7 yükseltme notları](https://www.postgresql.org/docs/release/18.7/)
- İzole `18.7` servisinde TCP üzerinden mevcut SCRAM parola doğrulaması, `db:push`, pg-boss `migrate` ve `doctor` ile uygulamanın E2E paketi doğrulandı. 552 test geçti, 1 test atlandı.1

## 3. Drizzle başlangıç migration'ı ve CI kontrolü

**Durum: Tamamlandı.**

- `drizzle/0000_initial.sql` ve Drizzle metadata'sı uygulama schema tanımlarından üretildi. Boş ve izole PostgreSQL 18.7'de migration uygulandı. İkinci çalıştırmada yeni migration kaydı oluşmadı. Mevcut lokal veritabanları için geçiş [bölüm 10'da](#10-runtime-ve-e2e-geçişi) ele alınır.
- `quality.yml`, çalışan bir PostgreSQL servisine ihtiyaç duymadan test `DATABASE_URL` değeriyle `db:check` ve `db:generate:check` çalıştırır. `pipeline.yml` push ve pull request için `drizzle/**` değişikliklerini kapsar.
- `db:check` Drizzle migration geçmişini denetler. `db:generate:check`, `db:generate` çalıştırır ve `drizzle/` altında yeni veya değişmiş dosya oluştuğunda ya da Drizzle son snapshot ile uyumu teyit edemediğinde başarısız olur. pg-boss schema geçmişi kendi paketinde kalır.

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

- Watch modu için `npm run docker:dev:build` ve `npm run docker:dev:up` komutlarını kullan. Production image provası için `npm run docker:prod:build` ve `npm run docker:prod:up` komutlarını kullan.
- Telemetry için `local/otel-collector/.env.example` dosyasını aynı dizinde `.env` olarak kopyala ve ilgili `docker:dev:telemetry:up` veya `docker:prod:telemetry:up` komutunu çalıştır.
- Lokal migration komutlarını repository kökünden çalıştır. Mevcut `deploy:migrate` akışında pg-boss CLI, bağlantıyı `PGBOSS_DATABASE_URL` üzerinden alır.
- Doğrudan Compose kullanırken repository kökünden `docker compose --project-directory . --env-file local/.env -f local/docker-compose.yml -f local/docker-compose.dev.yml` ile başla. Proje dizini ayarı, göreli yolları ve mevcut Compose proje/volume adlarını korur.

### Dizin ve erişim kuralları

- Lokal çalışma ortamına özgü Compose, environment ve destekleyici configuration/script dosyalarını kök `local/` altında düzenle. `docker/local/` veya `docker/otel-collector/local/` oluşturma. `docker/` altında yalnızca deployment image'ları ve ortak configuration dosyalarını tut.
- Lokal Compose ve CI/E2E, `script/seaweedfs/` altındaki ortak configuration ve setup script'ini kendi bucket'ları için kullanır. Test kodu ve test yardımcıları `test/` altında kalır. Lokal API, Collector ve test ortamı kendi environment dosyalarını kullanır.
- Kök dizindeki `.env.observability` ve `.env.observability.example` dosyalarını `local/otel-collector/.env` ve `local/otel-collector/.env.example` olarak taşı. Lokal Docker host log overlay'ini `local/otel-collector/docker-logs.yml` konumuna taşı. Compose `env_file` ve mount yollarını güncelle; Collector kimlik bilgilerine yalnız Collector erişebilsin. Eski dosya referanslarını kaldır.
- Taşınan dosyalara ait npm script'lerini, Compose build context, `env_file`, interpolation ve volume mount yollarını, lokal environment yükleme mekanizmasını ve ilgili dokümantasyonu güncelle. Compose dosyalarındaki göreli yolları yeni konuma göre çözümle; root Dockerfile ve ortak configuration erişimini koru. Mevcut CI path filtrelerini taşınan dosyalarla aynı commit içinde güncelle. Genel CI değişiklik tespitine bölüm 7'de geç.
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
- Her Docker build context'ini bağımsız değerlendir. Root context'te `script/`, `docker/` ve `local/` dizinlerini dışarıda tut. `drizzle/` istisnasını migration image ile birlikte bölüm 11'de, bağımsız context kurallarını ilgili sidecar image commit'inde ekle.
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

- FireLens / Fluent Bit için Grafana Cloud Loki output ve parsing configuration'ını hazırla. Production buffering ve retry ayarlarını deployment aşamasında ayrıntılandır. Gerekirse ARM64 uyumlu bağımsız Dockerfile ve build context'e ait `.dockerignore` oluştur. Custom image'ı ARM64 için build et; hazır image seçilirse ARM64 manifest desteğini kontrol et.
- Fluent Bit'i NestJS ve Collector ile aynı ECS task içerisinde ayrı log-router sidecar olarak çalışmaya hazırla. Pino stdout/stderr akışını ve trace correlation alanlarını koru; logları uygulamadan dosyaya yazma.
- FireLens tarafından oluşturulan input ile çakışan listener oluşturma. Production filesystem buffering (`storage.type filesystem`, `storage.path`, `storage.total_limit_size`, `storage.max_chunks_up`), retry ve ECS log driver ayarlarını bölüm 5'teki politika doğrultusunda deployment aşamasında yapılandır. `storage.sync` için varsayılan `normal` değerini kullan. Grafana kimlik bilgilerini image'a dahil etme.

## 7. CI tetikleyicileri ve required status check

### Mevcut Workflow ve Tetikleme Mantığı

- `.github/workflows/pipeline.yml` ve çağırdığı `quality.yml`, `unit-test.yml`, `build.yml`, `e2e-test.yml`, `publish-docs.yml` dosyalarını yeniden kullan; mevcut kontrolleri, bağımlılık sırasını ve dokümantasyon/SDK yayınlama davranışını koru. Yeni paralel CI/test workflow'ları oluşturma.
- Pipeline'ı yalnızca `main` ve `development` branch'lerine yapılan push'larda ve bu branch'leri hedefleyen PR'larda çalıştır; kaynak branch adı için kısıtlama uygulama. Diğer branch'lere yapılan push ve diğer hedeflere açılan PR'lar CI tetiklemez. Workflow seviyesindeki `paths` filtrelerini mevcut `pipeline.yml` içinde değişiklik tespiti ve koşullu job çalıştırmaya taşı. Yalnızca dokümantasyon veya örnek configuration değiştiğinde ağır kontrolleri ve SDK yayınlamayı atla; `workflow_dispatch` ile manuel CI çalıştırmayı yalnızca `main` ve `development` branch'leriyle sınırlandır ve bu durumda tam kontrol yap. Değişiklik tespiti güvenilir değilse tam CI çalıştır veya başarısız ol.
- Değişiklik tespitine mevcut CI girdilerini dahil et. Test ortamı için `.env.test`, E2E ve diğer CI script'leri için `script/**`, migration kontrolleri için `drizzle/**` ve `drizzle.config.ts` yollarını kapsa. Kök `Dockerfile` değişikliği de pipeline'ı tetikler. Diğer Docker, Compose veya Collector dosyalarını kullanan CI kontrolleri eklendiğinde ilgili yolları kapsama al.

### Required Status Check

- Mevcut `pipeline.yml` içinde tek, sabit isimli nihai required status check job'ı oluştur. Değişiklik tespiti ve `quality`, `unit-test`, `build`, `e2e-test` sonuçlarını `needs` ve `always()` ile değerlendir; yalnızca bilinçli atlama veya tüm gerekli kontrollerin başarısı halinde başarılı ol. Hata, iptal veya beklenmedik atlama halinde merge'i engelle. `publish-docs` PR merge kontrolünün parçası değildir.

## 8. pg-boss provisioning ve ortak migration komutu

- Bağımsız TypeScript CLI entrypoint ve `job-queue:provision` npm komutu oluştur.
- Ortak queue tanımlarını ve mevcut `provisionJobQueue()` fonksiyonunu yeniden kullan. Queue tanımlarını consumer instance'larından bağımsız erişilebilir kıl; tekrar tanımlama.
- DLQ/redrive ve feature queue'larını bağımlılık sırasına göre oluştur. Retry, dead-letter ve notification ayarlarını reconcile et; immutable ayarları doğrula.
- Komutu idempotent yap. Worker başlatma, job tüketme veya mevcut job'ları silme. Kaynakları kapat ve hata durumunda non-zero exit code döndür.

### Ortak komut

Local development, local E2E, CI/E2E ve AWS ortamlarında aynı `migrate` komutunu kullan. Alt komutları aşağıdaki sırayla çalıştır:

1. `npm run db:migrate` — Commit edilmiş uygulama migration'larını uygula.
2. `npm run job-queue:migrate` — pg-boss schema migration'larını uygula.
3. `npm run job-queue:doctor` — pg-boss schema integrity/drift kontrolü yap; otomatik onarım yapma. Varsa asynchronous migration'ların tamamlanma koşullarını dikkate al.
4. `npm run job-queue:provision` — Uygulamaya ait queue'ları hazırla.

```json
{
    "migrate": "npm run db:migrate && npm run job-queue:migrate && npm run job-queue:doctor && npm run job-queue:provision"
}
```

- Mevcut `deploy:migrate` akışını ortak `migrate` komutuna taşı. CLI kodunu `src/` altında tut ve gerekli derleme/çalıştırma adımlarını akışa dahil et.
- Tüm alt komutları aynı writer ve kimliğe yönlendir. Uygulama ve Drizzle için kullanılan `DATABASE_URL` değerini, pg-boss CLI'ın beklediği `PGBOSS_DATABASE_URL` değerine ortak komutta bağla. Lokal ve CI'da bütün adımların aynı veritabanına bağlandığını doğrula; host üzerinde çalışırken Drizzle'ın mevcut Compose hostname çözümünü hesaba kat.
- Herhangi bir adım hata verirse komut non-zero dönsün. İzole PostgreSQL üzerinde akışı iki kez çalıştırıp migration ve queue provisioning'in tekrar çalıştırılabildiğini doğrula. Runtime ve CI geçişini bölüm 10'da birlikte yap.
- AWS'de ortak komut, serialize edilmiş one-off ECS task'ta çalışır. Migration ve queue değişikliklerinin rolling deployment ve rollback sırasında önceki uygulama sürümüyle uyumunu koru. Initial root bu komutun dışında kalır.

## 9. PostgreSQL rolleri ve bootstrap

- `app_migration`: Uygulama ve pg-boss schema migration'ları ile queue provisioning için gerekli DDL/DML yetkileri.
- `app_runtime`: Uygulama CRUD, transaction, job publishing/consumption ve pg-boss maintenance için gerekli minimum yetkiler. Database owner veya superuser olmamalı; gereksiz DDL yetkisi verilmemeli.
- `app_replica`: Read replica üzerinden yalnızca gerekli schema ve nesnelere read-only erişim.
- Rol ve grant tanımlarını ve bunları uygulayan idempotent `npm run db:bootstrap` komutunu repoda hazırla. Ayrı yetkili bootstrap bağlantısıyla çalıştır; tekrar çalıştırma mevcut parola ve verileri korusun.
- İlk ve sonraki migration'larda `app_migration` tarafından oluşturulan nesneler için gerekli runtime ve read-only erişimini kur. Mevcut nesnelerin grant'lerini, yeni nesnelerin default privileges ve gerektiğinde migration içindeki grant'lerini kapsa. PostgreSQL ve pg-boss sürümlerinin gerektirdiği yetkileri uygulamanın CRUD, transaction, iş yayınlama, tüketme ve bakım işlemlerine göre belirle.
- İzole lokal PostgreSQL'de `db:bootstrap → migrate` akışını çalıştır. Runtime ve reader rollerinin izin verilen işlemleri yapabildiğini, runtime DDL ve reader write işlemlerinin reddedildiğini doğrula. Ayrı reader bağlantı kimliğini sınamak için tek izole instance yeterli. Test cleanup kimliğini runtime'dan ayrı tut. Yetki kontrollerini izole bağlantılarda yap. Uygulamanın kısıtlı rolle başlatılmasını ve E2E geçişini bölüm 10'da doğrula.
- PostgreSQL TCP bağlantılarını sunucu tarafında parola doğrulamasıyla kur. İlk AWS deployment'ında private ağda TLS kullanılmaz. Gerçek RDS rolleri ve grant'leri deployment sırasında ayrı Database Bootstrap task'ıyla oluşturulur. [Deployment Plan, bölüm 2.4](2-deployment.md#24-postgresql) · [Bölüm 3.2](2-deployment.md#32-database-bootstrap-ve-migration-taskları)

## 10. Runtime ve E2E geçişi

- Runtime değişikliğini ve onu kullanan lokal çalışma ve E2E başlangıç adımlarını aynı commit'e al.
- Tüm ortamlarda runtime schema migration, queue oluşturma ve configuration değiştirme işlemlerini kaldır; pg-boss client'ında `migrate: false` kullan. Queue varlığını ve uyumluluğunu doğruladıktan sonra worker'ları başlat; uyumsuzlukta startup başarısız olsun. Ortama göre otomatik provisioning istisnası oluşturma.
- E2E test altyapısında testler arası cleanup sırasında migration geçmişini ve provision edilmiş uygulama queue tanımlarını koru; yalnızca senaryo verilerini ve job'ları temizle. Test senaryosuna özgü geçici kaynakların yönetimini ortak uygulama provisioning'inden ayrı tut.
- Lokal development ve local E2E'de PostgreSQL hazır olduktan sonra yetkili kimlikle `npm run db:bootstrap`, ardından migration kimliğiyle `npm run migrate` çalıştır. Uygulamayı runtime kimliğiyle başlat.
- `e2e-test.yml` içindeki `db:push -- --force` adımını aynı bootstrap ve migration sırasıyla değiştir. Başarılı olunca E2E ve dinamik contract testlerini başlat. Migration veya provisioning başarısızsa uygulamayı ve testleri başlatma.
- `.env.example`, `.env.test` ve test helper'larını ayrı bağlantı kimlikleriyle uyumlu hale getir. CI/E2E kimlik bilgileri yalnız izole test servisine ait olsun. İlgili unit/E2E testlerini ve test rehberindeki altyapı kurallarını güncelle.
- İlk Drizzle migration'ından önce `db:push` ile hazırlanmış lokal veritabanları için veri koruyan geçişi ele al. Migration geçmişi ve mevcut schema eşleşmesini doğrulamadan mevcut veritabanını boş schema gibi migrate etme.

## 11. Migration image

- Root `Dockerfile` içinde Drizzle ve pg-boss araçlarını, migration dosyalarını ve CLI build çıktısını içeren ayrı Docker build target hazırla. Root `.dockerignore` içinde gerekli `drizzle/` dosyalarına izin ver ve secret/environment dosyalarını build context dışında tut.
- Aynı migration image ile `npm run db:bootstrap` ve `npm run migrate` çalıştırılabilsin. Production uygulama image'ı ile migration image'ı aynı commit'ten üretilebilsin. İzole PostgreSQL ile her iki komutu image içinden ve uygulama başlangıcını kısıtlı runtime rolüyle doğrula. AWS task tanımları deployment aşamasına aittir.
- NestJS production ve migration image'larını hedef `linux/arm64` için native veya emülasyonla build et. Image build ve çalışma doğrulamalarını bu commit'in tamamlanma kriteri olarak kullan.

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

- [Deployment Plan'da onaylanan startup akışını](2-deployment.md#32-database-bootstrap-ve-migration-taskları) lokal olarak doğrula ve gerekli hazırlığı tamamla. Root yoksa açıkça belirtilen e-posta adresi için mevcut admin invitation ve activation akışını kullan. Bu akış, veritabanı hazırlığı tamamlanıp uygulama başladığında devreye girer.
- Root mevcutsa hesap oluşturma veya hesabı değiştirme. Eşzamanlı startup'larda single-root invariant'ını ve idempotency'yi koru.
- Aktivasyon tamamlandığında root marker ve admin hesabının taşıyabileceği tüm izinleri sağla. Root yetkisi normal permission-management API'leriyle verilememeli.
- Başarılı ve başarısız provisioning işlemlerini hassas veri içermeden audit et. Davet, aktivasyon, idempotency ve concurrency davranışlarını test et. Root recovery kapsam dışıdır.

## 14. Branch Management ve Protection

### Branch Akışı

- Akış: herhangi bir çalışma branch'i → PR → `development` → lokal doğrulama → PR → `main` → başarılı CI sonrası otomatik AWS production deployment. Çalışma branch'leri için isim veya prefix zorunluluğu yoktur.
- `development` sürümünü production image ile lokal ortamda ayağa kaldır; ortak `npm run migrate` komutu ve gerekli servislerle doğrula. İnceleme tamamlanmadan `main` PR'ını merge etme.
- Yalnızca `main` push event'i deployment tetikleyebilir. `development`, diğer branch'ler ve PR event'leri AWS deployment tetiklemez; production deployment için merge sonrasında ek manuel onay yoktur.
- AWS kaynakları, GitHub production Environment, OIDC deployment yetkileri, deployment workflow implementasyonu ve Terraform bu planın kapsamı dışındadır.

### Development Branch Oluşturma

- Branch korumaları etkinleştirilmeden ve diğer proje hazırlıkları tamamlandıktan sonra güncel `main` branch'inden `development` branch'ini oluştur ve remote repository'ye push et. Branch zaten mevcutsa üzerine yazma; mevcut durumunu doğrula. Her iki branch'in remote repository'de hazır olduğunu doğrula.

### Repository Rulesets

- `main` ve `development` için Repository Rulesets uygula: doğrudan push yasak, PR ve bölüm 7'deki nihai CI status check zorunlu, force push ve branch silme yasak, PR konuşmaları çözümlenmiş olmalı; yönetici dahil bypass verme. Diğer branch'lerde doğrudan push serbest; branch isimlendirme kısıtlaması yok. Tek geliştiricili çalışma nedeniyle bağımsız reviewer onayı zorunlu değil; lokal inceleme sonrası manuel PR merge kullan. GitHub planının ruleset desteğini doğrula; gerekirse eşdeğer Branch Protection Rules kullan.
- Korumaları etkinleştirmeden önce branch'leri ve required check'i hazırla. Kod değişikliği, yalnızca dokümantasyon değişikliği ve başarısız kontrol içeren PR'larda beklenen merge davranışını doğrula. Terraform aşamasına geçmeden önce iki branch için de korumaların uygulandığını doğrula.

---

**Kapsam sınırı:** Terraform, AWS/IAM/SSM kaynakları, deployment pipeline implementasyonu, canlı ortam testleri, autoscaling/failover doğrulaması, monitoring ownership, resource sizing, load test ve ileri güvenlik geliştirmeleri sonraki aşamalara bırakılır. Mevcut environment variable ve AWS SDK credential provider chain altyapısı korunur.
