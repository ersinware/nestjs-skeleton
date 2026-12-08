# Deployment Preparation Plan

**Proje:** `nestjs-skeleton`  
**Kapsam:** İlk AWS deployment'ından önce repository içerisinde tamamlanacak geliştirmeler. Maddeler sorumluluk alanlarına ve implementasyon bağımlılıklarına göre gruplanmıştır.

## 1. Container Health Check

- Production `Dockerfile` içerisinde health check endpoint'ini `/api/health/ready` yerine `/api/health/live` olarak değiştir.
- Mevcut interval, timeout, start period ve retry değerlerini koru. Açıklamayı güncelle.
- `/api/health/live` başarılı olduğunda `204 No Content` yerine `200 OK` döndür; mevcut dependency-free davranışı koru. İlgili testleri ve OpenAPI response tanımını güncelle. Readiness ve status implementasyonlarını değiştirme.

## 2. OpenTelemetry Collector Image

Ortak configuration'ı `docker/otel-collector/` altında tut; lokal çalışma ortamına özgü dosyaları kök `local/` dizininde ayır (bkz. bölüm 9).

- Kök dizindeki `.env.observability` ve `.env.observability.example` dosyalarını sırasıyla `local/otel-collector/.env` ve `local/otel-collector/.env.example` olarak taşı. Yalnızca lokal Collector bu dosyayı kullansın; gerçek dosyayı Git dışında, örnek dosyayı secret içermeyecek şekilde Git içinde tut.
- Docker Compose `env_file` yolunu ve lokal API bind mount izolasyonunu yeni konuma göre güncelle. API container'ının Collector kimlik bilgilerine erişmesini engelle; eski `.env.observability` referanslarını kaldır.
- Collector build context izolasyonu için bölüm 10'daki ignore kurallarını uygula. Lokal environment dosyaları ve log overlay'i build context dışında kalsın.
- `docker/otel-collector/config.yml`: Ortak OTLP receiver, metrics/traces pipeline ve exporter için gerekli temel configuration. Production dayanıklılık ve kapasite ayarlarını deployment aşamasında ortak configuration üzerine uygula; lokal kullanım için bu ayarları zorunlu kılma.
- `local/otel-collector/docker-logs.yml`: Yalnızca lokal Docker host log collection overlay'i. Local Docker Compose, ortak configuration ve overlay'i volume mount ile kullansın.
- `docker/otel-collector/Dockerfile`: Ortak configuration'ı image'a dahil et; lokal overlay'i dahil etme. Build context olarak `docker/otel-collector/` dizinini kullan. Production deployment ve ileride eklenecek AWS development ortamı için aynı Dockerfile ve image yapısını kullan; ayrı `development/` veya `production/` build dizinleri oluşturma.
- Listen address, Grafana endpoint'i ve kimlik bilgileri gibi ortama özgü değerleri environment variable üzerinden sağla. Gereksiz configuration kopyaları oluşturma; ayrı overlay yalnızca gerçek bir ortam farkı gerektiğinde ekle.
- Collector'ı NestJS ile aynı ECS task içerisinde bağımsız sidecar olarak çalışmaya hazırla. ARM64 ve AMD64 uyumluluğunu, base image digest pinning ve non-root execution gereksinimlerini sağla.
- OTLP/HTTP üzerinden metrics ve traces alarak Grafana Cloud'a ileten mevcut pipeline'ı koru. Docker Compose log overlay'ini (`local/otel-collector/docker-logs.yml`) yalnızca lokal ortamda kullan; production image'a dahil etme.
- Production image ve configuration yapısını deployment aşamasında disk-backed queue, memory limiter ve retry ayarları uygulanabilecek şekilde hazırla. Lokal Collector için persistent queue, disk buffering ve özel retry ayarları zorunlu değildir (bkz. bölüm 9).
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

## 3. Redis Sürümü ve ElastiCache Uyumluluğu

**Hedef:** Amazon ElastiCache for Redis OSS. Valkey kapsam dışıdır.

- Stockholm (`eu-north-1`) bölgesinde AWS tarafından production kullanımına sunulan en güncel stabil Redis OSS engine sürümünü hedefle. Planlanan sürüm `7.1` (upstream Redis `7.0` uyumluluğu); implementasyon öncesinde desteği yeniden doğrula.
- Mevcut Redis `8.6.3` kullanımını hedef engine ile uyumlu hale getir. Lokal ve CI/E2E için uyumlu upstream image sürümü ve digest'i pinle. AWS engine sürümüyle upstream Docker tag'inin birebir aynı olduğunu varsayma.
- `session.adapter.ts` içindeki `HSETEX` kullanımını hedef engine desteklemiyorsa değiştir. Per-session expiration, atomik registration/rotation, replay protection, revocation, fail-closed ve cleanup garantilerini koru. Alternatif storage modelini implementasyon sırasında belirle.
- Cache, session ve rate-limit mantıksal store ayrımını ve üç bağımsız client configuration'ını tüm ortamlarda koru. Store'ların aynı Redis endpoint'ine yönlendirilebilmesini sağla; `NODE_ENV` veya branch bazlı uygulama koşulları oluşturma.
- İlk AWS deployment yalnızca production ortamını kapsar: üç bağımsız Redis deployment'ı kullan; cache `allkeys-lru`, session ve rate limiting `noeviction`. İleride AWS development ortamı eklendiğinde tek Redis OSS deployment'ı ve üç mantıksal store ortak `noeviction` politikasını kullanacak. Lokal ve CI/E2E ortamında bağlantı topolojisi uyumluluğunu yalnızca gerekli işlevsel testlerle doğrula; AWS memory ve eviction ayarlarını bu ortamlara taşımayı zorunlu kılma. AWS development kaynaklarını şimdi oluşturma.
- Store'ları ortak DB 0 üzerinde çakışmayan key namespace'leri ve ayrı ACL kullanıcılarıyla izole et. Cache, session ve rate-limit adapter'larının ve Lua script'lerinin kullandığı bütün key'leri, varsa Pub/Sub channel'larını ve test cleanup işlemlerini bu ayrıma göre doğrula. `SELECT` ile ayrı logical database'lere bağımlı olma.
- Tek Redis instance içinde `maxmemory` ve `maxmemory-policy` store bazında ayrılamaz. Gelecekteki AWS development ortamında paylaşılan kaynak kapasitesi, ortak hata alanı ve bellek dolduğunda `noeviction` nedeniyle yazma hataları kabul edilir; session ve rate-limit key'lerinin eviction ile silinmesine izin verme. Fiziksel Redis kaynaklarının yapılandırılması Terraform aşamasına aittir.
- Tüm ortamlarda least privilege uygula. Her store için ayrı ACL kullanıcısı (`app_cache`, `app_session`, `app_rate_limit`) tanımla; yalnızca gerekli komutlara ve key pattern'lerine izin ver. Lua script'lerinin kullandığı komutları ve anahtarları da değerlendir. Gereksiz yönetimsel komutları engelle.
- Redis client configuration'ına kullanıcı adı desteği ekle; kimlik bilgilerini environment üzerinden sağla. Uygulamada geniş yetkili default/admin kullanıcı kullanma.
- Cache, session ve rate-limit bağlantılarında tüm ortamlarda TLS, sertifika zinciri ve hostname doğrulamasını zorunlu kıl. TLS veya doğrulamayı devre dışı bırakan seçenekleri kaldır. Lokal ve CI/E2E Redis servislerinde TLS ve güvenilir CA yapılandır; private key'leri commit etme.
- `.env.example`, `.env.test`, environment validation, client factory'leri ve test helper'larını TLS ve ACL kimlik bilgileriyle uyumlu hale getir. Test cleanup için ayrı yetkili kimlik kullan; runtime yetkilerini genişletme.
- Lokal ve CI/E2E ortamlarında aynı kısıtlı uygulama yetkilerini kullan; gerekli işlemlerin başarılı, yetkisiz işlemlerin reddedildiğini test et. Test altyapısının yönetim ve cleanup yetkilerini uygulama kimliğinden ayrı tut.
- Mevcut `ioredis`, `redis` ve `@nestjs-redis/throttler-storage` paketlerini uyumluluk gerektirmedikçe değiştirme.
- Önce izole lokal ortamda, temiz Redis volume'larıyla unit ve E2E testlerini çalıştır. Mevcut veri volume'larını silme veya eski engine ile doğrudan açma. Yalnızca gerekli kaynak kodu değişikliklerini yap; testler başarılı olduğunda CI/E2E servislerini güncelle.

## 4. PostgreSQL Sürümü ve TLS

- Mevcut PostgreSQL `18.4` sürümünü, Stockholm bölgesinde RDS'in production kullanımına sunduğu en güncel stabil major/minor sürüme yükselt. Planlanan hedef `18.7`; implementasyon öncesinde güncel GA desteğini yeniden doğrula. Preview sürümleri kullanma.
- Lokal Docker Compose ve CI/E2E image sürümü ile digest'ini hedef RDS sürümüne göre güncelle. Major upgrade durumunda mevcut data volume uyumluluğunu kontrol et; onaysız veri silme.
- Primary, read replica, pg-boss ve migration bağlantılarında tüm ortamlarda TLS, sertifika zinciri ve hostname doğrulamasını zorunlu kıl. TLS veya doğrulamayı devre dışı bırakan configuration seçenekleri sunma.
- `DATABASE_TLS_CA_PATH` environment variable'ını zorunlu tanımla. CA dosyası eksik, okunamaz veya geçersizse işlem başarısız olsun. Connection URL parametrelerinin TLS doğrulamasını zayıflatmasını engelle.
- Ortak TLS configuration politikasını uygulama ve migration bağlantılarında kullan. AWS RDS CA bundle'ını production ve migration image'larına dahil et; sertifika yaşam döngüsüne göre güncelle.
- Lokal development ve CI/E2E PostgreSQL servislerinde TLS yapılandır. Bağlantı hostname'leriyle uyumlu sunucu sertifikaları ve ilgili CA sertifikalarını kullan. Private key'leri repository'ye commit etme.
- `.env.example`, `.env.test`, environment validation ve test helper'larını zorunlu TLS, CA path ve ayrı database kimlikleriyle uyumlu hale getir. Test cleanup bağlantılarında da TLS doğrulamasını koru.
- Drizzle, pg-boss ve uygulama uyumluluğunu lokal testlerle doğrula.

### Least Privilege — Database Access

- `app_migration`: Uygulama ve pg-boss schema migration'ları ile queue provisioning için gerekli DDL/DML yetkileri.
- `app_runtime`: Uygulama CRUD, transaction, job publishing/consumption ve pg-boss maintenance için gerekli minimum yetkiler. Database owner veya superuser olmamalı; gereksiz DDL yetkisi verilmemeli.
- `app_replica`: Read replica üzerinden yalnızca gerekli schema ve nesnelere read-only erişim.
- Tüm ortamlarda ayrı bağlantı kimlikleri kullan. Yeni migration nesnelerine gerekli runtime/read-only grant'lerinin uygulanmasını sağla. Kesin grant'leri kullanılan PostgreSQL ve pg-boss sürümlerine göre belirle.
- Lokal ve CI/E2E servislerinde rol ve grant kurulumunu hazırla; migration ve test cleanup işlemlerini kısıtlı runtime kimliğiyle karıştırma. Gerekli işlemlerin başarılı, yetki dışı işlemlerin reddedildiğini test et. AWS rol ve ACL kaynaklarının oluşturulması deployment aşamasına bırakılır.

## 5. Container Log Forwarding

- FireLens / Fluent Bit için Grafana Cloud Loki output ve parsing configuration'ını hazırla. Production buffering ve retry ayarlarını deployment aşamasında ayrıntılandır. Gerekirse ARM64 uyumlu bağımsız Dockerfile oluştur.
- Fluent Bit'i NestJS ve Collector ile aynı ECS task içerisinde ayrı log-router sidecar olarak çalışmaya hazırla. Pino stdout/stderr akışını ve trace correlation alanlarını koru; logları uygulamadan dosyaya yazma.
- FireLens tarafından oluşturulan input ile çakışan listener oluşturma. Production filesystem buffering (`storage.type filesystem`, `storage.path`, `storage.sync full`, `storage.total_limit_size`, `storage.max_chunks_up`), retry ve ECS log driver ayarlarını bölüm 2'deki politika doğrultusunda deployment aşamasında yapılandır. Grafana kimlik bilgilerini image'a dahil etme.

## 6. Database Migration

### Migration Image

- Initial Drizzle migration'ı oluştur ve migration dosyalarını repository'ye commit et.
- Drizzle ve pg-boss migration araçlarını ve gerekli dosyaları içeren ayrı Docker build target oluştur. `migrate` komutunun image içerisinde çalışmasını sağla.
- Migration CLI'ını `src/` altında oluştur. Gerekli CA bundle'ını ilgili image'lara dahil et; build context ve hassas dosya izolasyonu için bölüm 10'daki kuralları uygula.

### Ortak Migration Command

Local development, local E2E, CI/E2E ve AWS ortamlarında aynı `migrate` komutunu kullan. Alt komutları aşağıdaki sırayla çalıştır:

1. `npm run db:migrate` — Commit edilmiş uygulama migration'larını uygula.
2. `npm run job-queue:migrate` — pg-boss schema migration'larını uygula.
3. `npm run job-queue:doctor` — pg-boss schema integrity/drift kontrolü yap; otomatik onarım yapma. Varsa asynchronous migration'ların tamamlanma koşullarını dikkate al.
4. `npm run job-queue:provision` — Uygulamaya ait queue'ları hazırla (bkz. bölüm 7).

```json
{
    "migrate": "npm run db:migrate && npm run job-queue:migrate && npm run job-queue:doctor && npm run job-queue:provision"
}
```

- Local development ve local E2E ortamlarında komutu hedef PostgreSQL hazır olduktan sonra manuel çalıştır.
- CI/E2E ortamında komutu bölüm 11'deki test akışına göre çalıştır.
- AWS ortamlarında aynı komutu serialize edilmiş one-off ECS task üzerinden çalıştır. Migration ve queue değişikliklerinin rolling deployment sırasında mevcut uygulama sürümüyle uyumunu koru.
- Hedef primary PostgreSQL veritabanını `DATABASE_URL` üzerinden belirle; ortama göre farklı migration komutu veya davranışı tanımlama. Tüm alt komutlarda aynı bağlantı bilgilerini ve zorunlu TLS politikasını kullan. Lokal kullanım için gerekli CLI dosyalarının derleme/çalıştırma adımlarını ortak komut akışında karşıla.
- Herhangi bir adım başarısız olursa komut başarısız olmalı; uygulama başlatma veya test/deployment işlemlerine devam edilmemeli. Root provisioning bu komuta dahil edilmez.

## 7. Job Queue Provisioning

- Bağımsız TypeScript CLI entrypoint ve `job-queue:provision` npm komutu oluştur.
- Ortak queue tanımlarını ve mevcut `provisionJobQueue()` fonksiyonunu yeniden kullan. Queue tanımlarını consumer instance'larından bağımsız erişilebilir kıl; tekrar tanımlama.
- DLQ/redrive ve feature queue'larını bağımlılık sırasına göre oluştur. Retry, dead-letter ve notification ayarlarını reconcile et; immutable ayarları doğrula.
- Komutu idempotent yap. Worker başlatma, job tüketme veya mevcut job'ları silme. Kaynakları kapat ve hata durumunda non-zero exit code döndür.
- Tüm ortamlarda runtime schema migration, queue oluşturma ve configuration değiştirme işlemlerini kaldır; pg-boss client'ında `migrate: false` kullan. Queue varlığını ve uyumluluğunu doğruladıktan sonra worker'ları başlat; uyumsuzlukta startup başarısız olsun. Ortama göre otomatik provisioning istisnası oluşturma.
- E2E test altyapısında testler arası cleanup sırasında migration geçmişini ve provision edilmiş uygulama queue tanımlarını koru; yalnızca senaryo verilerini ve job'ları temizle. Test senaryosuna özgü geçici kaynakların yönetimini ortak uygulama provisioning'inden ayrı tut.
- Bölüm 4'teki least privilege politikasını uygula. `migrate` komutunu migration/provisioning kimliğiyle, uygulamayı kısıtlı runtime kimliğiyle çalıştır; pg-boss maintenance ve worker işlemlerinin gerektirdiği yetkileri koru.
- CLI'ı `migrate` akışına dahil et ve ilgili unit/E2E testlerini güncelle.

## 8. Initial Root Provisioning

**İlgili issue:** [#9 — Establish controlled root account provisioning and recovery](https://github.com/ersinware/nestjs-skeleton/issues/9) (yalnızca initial provisioning).

- Açıkça belirtilen e-posta adresi için mevcut admin invitation ve activation akışını kullanan bağımsız CLI komutu oluştur. Deployment sırasında çağrılabilir olmalı; `migrate` kapsamına dahil edilmemeli.
- Root mevcutsa yeni hesap oluşturma veya mevcut hesabı değiştirme. Eşzamanlı çağrılarda single-root invariant'ını koru.
- Aktivasyon tamamlandığında root marker ve admin hesabının taşıyabileceği tüm izinleri sağla. Root yetkisi normal permission-management API'leriyle verilememeli.
- Başarılı ve başarısız provisioning işlemlerini hassas veri içermeden audit et; idempotency ve concurrency davranışlarını test et.
- Root recovery kapsam dışıdır.

## 9. Local Development Structure

`local`, geliştiricinin bilgisayarındaki çalışma ortamını; `development`, değişikliklerin entegre edildiği Git branch'ini; `production`, ilk ve tek AWS deployment ortamını; `test` ise izole test ortamını ifade eder. AWS development ortamı şimdilik oluşturulmaz. Lokal doğrulamada production-grade image ve ortak migration akışı kullanılır. İleride eklenecek AWS development ortamı aynı image yapısını ve uygulama davranışını kullanacak; altyapı, configuration ve kimlik bilgileri ayrı olacak.

Hedef dizin yapısı (ilgili dosyalar):

```text
/
├── local/
│   ├── docker-compose.yml
│   ├── docker-compose.dev.yml
│   ├── docker-compose.prod.yml
│   ├── otel-collector/
│   │   ├── .env
│   │   ├── .env.example
│   │   └── docker-logs.yml
│   └── seaweedfs/
│       ├── s3.json
│       └── setup.sh
├── docker/
│   ├── otel-collector/
│   │   ├── .dockerignore
│   │   ├── config.yml
│   │   └── Dockerfile
│   └── fluent-bit/
├── src/
├── test/
└── Dockerfile
```

- Lokal çalışma ortamına özgü Compose, environment ve destekleyici configuration/script dosyalarını kök `local/` altında düzenle. `docker/local/` veya `docker/otel-collector/local/` oluşturma. `docker/` altında yalnızca deployment image'ları ve ortak configuration dosyalarını tut.
- SeaweedFS configuration ve setup script'lerini `local/seaweedfs/` altında tek kopya olarak tut; mevcut CI/E2E workflow referanslarını yeni konuma güncelle. Test altyapısını `test/` altında, `.env.test` ve ortak environment sözleşmesini lokal dosyalardan ayrı tut.
- Taşınan dosyalara ait npm script'lerini, Compose build context, `env_file`, interpolation ve volume mount yollarını, lokal environment yükleme mekanizmasını ve ilgili dokümantasyonu güncelle. Compose dosyalarındaki göreli yolları yeni konuma göre çözümle; root Dockerfile ve ortak configuration erişimini koru. CI/E2E değişiklik tespiti kapsamını bölüm 11 ile tutarlı güncelle.
- Compose dev/prod varyantları yalnızca lokal kaynak kodu ile çalışma ve production image rehearsal modlarını ifade eder; AWS development/production deployment configuration'ı olarak kullanılmaz. Migration komutunun lokal çalışmasını bozma.
- API container'ına yalnızca gerekli dosyaları ve kendi runtime kimlik bilgilerini erişilebilir kıl; geniş bind mount'ların Collector, migration, test cleanup veya altyapı kimlik bilgilerini açığa çıkarmadığını doğrula. Mevcut lokal veri volume'larını koru; Compose dosyalarının taşınmasıyla project/volume isimlerinin istemeden değişmesini engelle.

### Lokal ve CI/E2E Configuration Sadeleştirmesi

- Lokal Compose, test servisleri, Collector ve ilgili script/environment configuration'larını gözden geçir; işlevsel çalışma veya test için gerekli olmayan production tuning ve dayanıklılık ayarlarını kaldır. Kullanılmayan volume, environment variable ve configuration referanslarını temizle; mevcut kullanıcı verilerini silme.
- Redis için özel `maxmemory`, eviction policy, bellek rezervi ve persistence tuning ayarlarını yalnızca doğrulanan davranış gerektiriyorsa kullan. CI/E2E pipeline'ında production Parameter Group benzeri ayrıntılı configuration oluşturma.
- Lokal Collector için temel telemetry alma ve iletme akışını koru. Özel retry/backoff, persistent sending queue, `file_storage`, fsync, disk buffer ve backlog yönetimini zorunlu kılma; yalnızca gerçekten kullanılan işlevler için gerekli ayarları tut. CI'da telemetry servisini test gerektirmedikçe başlatma.
- Engine uyumluluğu, TLS ve hostname doğrulaması, least privilege, ortak migration/provisioning, namespace izolasyonu ve test determinizmi gereksinimlerini koru. Sadeleştirme uygulama davranışını veya güvenlik sözleşmesini değiştirmemeli; doğrulanan davranış için gerekli özel ayarlar ilgili test kapsamıyla sınırlı kalmalı.
- Production kaynak kapasitesi, eviction, connection pool tuning ve telemetry retry/buffering/storage ayrıntılarını Deployment Plan'da (D05, D06, D12) belirle ve AWS deployment aşamasında uygula. Onaylanmış production mimari kararlarını değiştirme.

## 10. Git ve Docker Ignore Rules

- Repository'nin `.gitignore`, root `.dockerignore` ve bağımsız image build context'lerine ait `.dockerignore` dosyalarını yeni dizin yapısı ve gerçek kullanım üzerinden gözden geçir. Tekrarlanan, eski veya gereksiz kuralları kaldır; ignore kurallarını yalnızca gerçekten gerekli dosya ve dizinlerle sınırla.
- Gerçek `.env` dosyalarını, secret ve private key'leri Git ve Docker build context'lerinden hariç tut. Secret içermeyen `.env.example` ve `.env.test` dosyalarını Git'te tut; image build context'lerine dahil etme. Mevcut genel `.env`/`.env.*` ignore kurallarını ve gerekli istisnaları yeniden kullan; eski `.env.observability.example` istisnasını kaldır.
- Her Docker build context'ini bağımsız değerlendir. Root context'te migration image için gerekli `drizzle/` dosyalarına izin ver; `script/` ve `docker/` exclusion'larını koru; `local/` dizinini de root build context dışında tut. Collector ve diğer bağımsız sidecar build context'leri için ayrı `.dockerignore` oluştur; yalnızca ilgili build için gerekli dosyalara izin ver.
- `git check-ignore` ile gerekli ignore/exception davranışlarını, Docker build ile gerekli dosyaların erişilebilirliğini ve hassas dosyaların build context/image dışında kaldığını doğrula. Ignore kurallarının önceden track edilen secret'ları Git geçmişinden kaldırmadığını dikkate al.

## 11. CI Pipeline

### Mevcut Workflow ve Tetikleme Mantığı

- `.github/workflows/pipeline.yml` ve çağırdığı `quality.yml`, `unit-test.yml`, `build.yml`, `e2e-test.yml`, `publish-docs.yml` dosyalarını yeniden kullan; mevcut kontrolleri, bağımlılık sırasını ve dokümantasyon/SDK yayınlama davranışını koru. Yeni paralel CI/test workflow'ları oluşturma.
- Pipeline'ı yalnızca `main` ve `development` branch'lerine yapılan push'larda ve bu branch'leri hedefleyen PR'larda çalıştır; kaynak branch adı için kısıtlama uygulama. Diğer branch'lere yapılan push ve diğer hedeflere açılan PR'lar CI tetiklemez. Workflow seviyesindeki `paths` filtrelerini mevcut `pipeline.yml` içinde değişiklik tespiti ve koşullu job çalıştırmaya taşı. Yalnızca dokümantasyon veya örnek configuration değiştiğinde ağır kontrolleri ve SDK yayınlamayı atla; `workflow_dispatch` ile manuel CI çalıştırmayı yalnızca `main` ve `development` branch'leriyle sınırlandır ve bu durumda tam kontrol yap. Değişiklik tespiti güvenilir değilse tam CI çalıştır veya başarısız ol.
- `docker/**`, `.dockerignore`, `.env.test` ve taşınan lokal altyapının CI/build/test davranışını etkileyen yollarını (`local/docker-compose*.yml`, `local/seaweedfs/**`, `local/otel-collector/docker-logs.yml` ve ilgili yeni configuration/script yolları) değişiklik tespiti kapsamına al; eski Compose yollarını güncelle.

### Migration Quality Gate

- Migration kontrollerini mevcut `quality.yml` içine ekle.
- `db:check`: `drizzle-kit check` ile commit edilmiş migration geçmişinin tutarlılığını ve çakışmalarını kontrol et.
- `db:generate:check`: `db:generate` ile TypeScript schema tanımlarının son migration snapshot'ıyla uyumunu kontrol et. Temiz CI checkout'ında `git status --porcelain -- drizzle/` ile tracked ve untracked değişiklikleri tespit et. Yeni/değişmiş migration veya metadata oluşursa ya da generation başarısız olursa CI'ı durdur. Dosyaları otomatik commit etme; etkileşimli girdiye bağımlı olma.
- `DATABASE_URL` zorunluluğunu ve mevcut doğrulama mekanizmasını koru. Statik migration kontrolleri için CI ortamında geçerli formatta bir test URL’si sağla (`postgresql://postgres:postgres@localhost:5432/postgres`); çalışan bir PostgreSQL instance’ı gerekmez. Bu amaçla `drizzle.config.ts` dosyasını değiştirme.
- pg-boss migration'ları npm paketi tarafından sağlandığından ayrıca generation check oluşturma.

### E2E Altyapısı

- CI/E2E workflow'unda mevcut `db:push -- --force` adımını `npm run migrate` ile değiştir. Geçici test PostgreSQL servisi hazır olduktan sonra, E2E ve dinamik contract testlerinden önce çalıştır.
- PostgreSQL, Redis, TLS, yetkilendirme ve lokal altyapı değişikliklerini ilgili bölümlere uygun olarak mevcut `e2e-test.yml` içinde uygula. Test servislerini bölüm 9'daki sadeleştirme ilkelerine göre yapılandır; yalnızca doğrulanan davranışın gerektirdiği özel ayarları kullan.

### Image Verification

- NestJS production, migration, OpenTelemetry Collector ve FireLens / Fluent Bit image'larını (custom image gerekmiyorsa seçilen hazır image'ı) hedef `linux/arm64` mimarisi için doğrula. Custom image'ları native ARM64 veya emülasyon ile build et; hazır image'larda ARM64 manifest desteğini kontrol et. Lokal/CI build ve doğrulama hatalarında hazırlığı tamamlanmış kabul etme.

### Required Status Check

- Mevcut `pipeline.yml` içinde tek, sabit isimli nihai required status check job'ı oluştur. Değişiklik tespiti ve `quality`, `unit-test`, `build`, `e2e-test` sonuçlarını `needs` ve `always()` ile değerlendir; yalnızca bilinçli atlama veya tüm gerekli kontrollerin başarısı halinde başarılı ol. Hata, iptal veya beklenmedik atlama halinde merge'i engelle. `publish-docs` PR merge kontrolünün parçası değildir.

## 12. Branch Management ve Protection

### Branch Akışı

- Akış: herhangi bir çalışma branch'i → PR → `development` → lokal doğrulama → PR → `main` → başarılı CI sonrası otomatik AWS production deployment. Çalışma branch'leri için isim veya prefix zorunluluğu yoktur.
- `development` sürümünü production image ile lokal ortamda ayağa kaldır; ortak `npm run migrate` komutu ve gerekli servislerle doğrula. İnceleme tamamlanmadan `main` PR'ını merge etme.
- Yalnızca `main` push event'i deployment tetikleyebilir. `development`, diğer branch'ler ve PR event'leri AWS deployment tetiklemez; production deployment için merge sonrasında ek manuel onay yoktur.
- AWS kaynakları, GitHub production Environment, OIDC deployment yetkileri, deployment workflow implementasyonu ve Terraform bu planın kapsamı dışındadır.

### Development Branch Oluşturma

- Branch korumaları etkinleştirilmeden ve diğer proje hazırlıkları tamamlandıktan sonra güncel `main` branch'inden `development` branch'ini oluştur ve remote repository'ye push et. Branch zaten mevcutsa üzerine yazma; mevcut durumunu doğrula. Her iki branch'in remote repository'de hazır olduğunu doğrula.

### Repository Rulesets

- `main` ve `development` için Repository Rulesets uygula: doğrudan push yasak, PR ve bölüm 11'deki nihai CI status check zorunlu, force push ve branch silme yasak, PR konuşmaları çözümlenmiş olmalı; yönetici dahil bypass verme. Diğer branch'lerde doğrudan push serbest; branch isimlendirme kısıtlaması yok. Tek geliştiricili çalışma nedeniyle bağımsız reviewer onayı zorunlu değil; lokal inceleme sonrası manuel PR merge kullan. GitHub planının ruleset desteğini doğrula; gerekirse eşdeğer Branch Protection Rules kullan.
- Korumaları etkinleştirmeden önce branch'leri ve required check'i hazırla. Kod değişikliği, yalnızca dokümantasyon değişikliği ve başarısız kontrol içeren PR'larda beklenen merge davranışını doğrula. Terraform aşamasına geçmeden önce iki branch için de korumaların uygulandığını doğrula.

---

**Kapsam sınırı:** Terraform, AWS/IAM/SSM kaynakları, deployment pipeline implementasyonu, canlı ortam testleri, autoscaling/failover doğrulaması, monitoring ownership, resource sizing, load test ve ileri güvenlik geliştirmeleri sonraki aşamalara bırakılır. Mevcut environment variable ve AWS SDK credential provider chain altyapısı korunur.
