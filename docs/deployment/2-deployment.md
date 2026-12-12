# Deployment Plan — nestjs-skeleton

**Kapsam:** İlk AWS production deployment'ı; Terraform, GitHub Actions, deployment otomasyonu ve temel operasyonel güvenlik.

`docs/deployment/1-pre-deployment.md` kapsamındaki hazırlıklar, mevcut CI ve branch korumaları tamamlanmış olmalıdır. Operatör rol ve grant SQL'ini CloudShell VPC üzerinden uygular. ECS Migration task'ı ortak migration komutunu çalıştırır.

Kapsamlı canlı ortam, restore/failover, storage ve güvenlik doğrulamaları Post-Deployment Plan'a aittir. İleri AWS security hardening her iki planın da dışında, daha sonraki bağımsız aşamada ele alınır.

## 1. Bootstrap

### 1.1. Ortam ve bütçe

| Parametre                 | Değer                    |
| ------------------------- | ------------------------ |
| AWS account               | Mevcut tek hesap         |
| Region                    | Stockholm (`eu-north-1`) |
| Environment               | `production`             |
| Toplam kredi              | 140 USD                  |
| Kullanım bütçesi / rezerv | 100 USD / 40 USD         |
| Fiyatlandırma             | On-Demand                |

- Ek ödeme kabul edilmez. Üç AZ ve veri servislerinin HA topolojisini koru; gerekirse yayın süresini kısalt. 7/24 yayın veya availability SLA taahhüdü yoktur. Reserved Instances ve Savings Plans kullanma.
- AWS development ortamı ve Organizations oluşturma. Ortak modülleri account/environment parametreleriyle gelecekteki multi-account yapısına hazır tut. Gelecekte management, development ve production account'ları ayrılır; workload'lar member account'larda, IAM Identity Center, SCP, ayrı OIDC rolleri, VPC, state ve secrets ile izole edilir. Geçişte bütçe yeniden değerlendirilir; `development` ve `main` kendi ortamlarına deploy eder.
- Küçük başlangıç kapasitesi ve managed servisler kullan; EKS, API Gateway, Aurora, RDS Proxy, ayrı queue servisi ve multi-region kapsam dışıdır.
- Kredi uygunluğunu, kalan krediyi ve son kullanma tarihini takip et. AWS Budgets ve Cost Anomaly Detection kesin harcama limiti değildir; yapılandırmaları Foundation aşamasında kurulur. Kredi tükenmeden ücretli kaynakları kontrollü kaldır; snapshot, storage ve diğer kalan giderleri hesaba kat. Altyapı yeniden oluşturulabilir ve gerekli veriler korunabilir olmalı.

#### Maliyet kontrolü

- Stockholm On-Demand ön hesabı iki ECS task ve üç aktif NAT AZ varsayar. RDS cluster compute yaklaşık 0,255 USD/saat, altı Valkey node'u 0,096 USD/saat, ECS 0,08688 USD/saat ve NAT 0,138 USD/saat tutar. Ara toplam yaklaşık 0,576 USD/saat. Valkey ön hesabı, mevcut 0,120 USD/saat Redis OSS tahminine AWS'nin node-based Valkey için yayımladığı %20 fiyat farkını uygular. [RDS bölgesel fiyatı](https://sparecores.com/database/aws/db.c6gd.medium) · [Redis OSS fiyat referansı](https://instances.usage.ai/aws/elasticache/cache.t4g.micro) · [ElastiCache fiyatlandırması](https://aws.amazon.com/elasticache/pricing/) · [Fargate bölgesel fiyatı](https://instances.usage.ai/fargate?region=eu-north-1) · [NAT bölgesel fiyatı](https://natiffy.com/nat-gateway-pricing/) · [AWS NAT fiyatlandırması](https://aws.amazon.com/vpc/pricing/)
- Ara toplam ALB, storage, public IPv4, data processing/transfer, snapshot, ECR, KMS ve diğer giderleri içermez. Bu ara toplamla 100 USD yaklaşık 174 saatlik (7,2 gün) teorik üst sınır sağlar. İki normal, üç maksimum ve dört rolling task senaryosunda nihai storage seçimi ve güncel bölgesel Valkey fiyatıyla AWS Pricing Calculator/Price List üzerinden toplam maliyeti ve güvenli yayın süresini deployment öncesi doğrula.

### 1.2. Terraform yapısı ve state

`infrastructure/` altında `bootstrap/`, sorumluluk bazlı `modules/` ve `environments/production/{foundation,service}/` kullan. Terragrunt veya HCP Terraform ekleme.

| State      | Uygulayan                                  | Sorumluluk                                                                                                                                                                    |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bootstrap  | İlk kurulumda operatör                     | Terraform state bucket'ı, başlangıç IAM ve GitHub OIDC                                                                                                                        |
| Foundation | İlk kurulumda operatör                     | Bütçe ve temel audit, VPC, kalıcı RDS, DB bağlantıları için SSM, ECR, ECS cluster, CloudShell erişimi ve ilk Migration task tanımı için gerekli IAM, ağ ve log yapılandırması |
| Service    | İlk API yayınından itibaren GitHub Actions | Aynı VPC, RDS ve ECS cluster üzerinde API servisi, ElastiCache for Valkey, uygulama S3 bucket'ı, ALB, CloudFront, autoscaling ve uygulama monitoring                          |

- State'leri `bootstrap → foundation → service` sırasıyla uygula; teardown ters sırada ilerler, normal teardown bootstrap'ı kapsamaz. State'ler arasında AWS data source'ları ve gerektiğinde SSM üzerinden hassas olmayan ID/ARN/endpoint paylaşımı kullan.
- S3 remote backend: ayrı state key'leri, varsayılan SSE-S3, versioning, Block Public Access, `use_lockfile=true`, `force_destroy=false`; noncurrent version expiration 30 gün. Mevcut state sürümünü süreye bağlı silme. Özel KMS key veya DynamoDB kullanma.
- İlk bootstrap'ı local state ile yap, ardından `terraform init -migrate-state` çalıştır. Lokal IAM Identity Center ve CI/CD GitHub OIDC ile geçici credentials kullan.
- Terraform (1.11+) ve uyumlu AWS Provider sürümlerini pinle, `.terraform.lock.hcl` commit et. State ve saved plan dosyalarını commit etme.
- Naming: `<project>-<environment>-<resource>`. Provider `default_tags` ile yalnız `Project=nestjs-skeleton`, `Environment=production` ortak tag'lerini uygula; AWS Billing cost allocation aktivasyonu yap. CD'nin oluşturduğu kaynaklarda aynı tag'leri kullan.

### 1.3. Erişim ve temel güvenlik

- AWS root MFA etkin; root access key, kalıcı AWS access key ve SSH erişimi yok. Least privilege, defense in depth, zero trust, default deny, fail secure, network izolasyonu ve encryption uygula.
- Terraform, image build, deployment, ECS execution/runtime, Migration task'ı, CloudShell veritabanı operatörü ve Grafana integration rollerini ayır. OIDC trust ve `iam:PassRole` kapsamını sınırlandır.
- GitHub `production` Environment oluştur; yalnız `main` deployment yapabilsin. Required reviewers ve wait timer kullanma. Deployment job'ını bu Environment'a bağla; OIDC trust'ı repository ve Environment kimliğiyle sınırlandır.
- Stockholm'de ücretsiz IAM Access Analyzer external access analyzer etkinleştir; ücretli internal/unused analyzer kullanma.
- [Repository Rulesets](1-pre-deployment.md#repository-rulesets) kurallarının `main` ve `development` için etkin olduğunu doğrula. GitHub Secret Scanning ve Push Protection desteği varsa etkinleştir. GitHub Actions referanslarını tam commit SHA ile sabitle; workflow/job izinlerini minimum kapsamda tut.

## 2. AWS altyapısı

### 2.1. Network

- VPC üç AZ'yi desteklemeli. Internal ALB, private ECS subnet'leri ve PostgreSQL/Valkey için ortak isolated data subnet grubu kullan. ECS public IP kullanma; data subnet'lerine internet route verme.
- Outbound erişim için Regional NAT Gateway, S3 erişimi için S3 Gateway Endpoint kullan. CloudFront VPC Origin için gerekli ağ ön koşullarını sağla. Security group zincirinde yalnız gerekli portlara izin ver; PostgreSQL ve Valkey ayrı security group'larla izole edilir. Origin bypass'ı engelle; gereksiz NACL veya ücretli interface endpoint ekleme.

### 2.2. Secret management ve IAM

- SSM Standard Parameter Store kullan: hassas olmayan değerler `String`, hassas değerler `SecureString`; AWS-managed `aws/ssm` KMS key. Secrets Manager ve özel KMS key oluşturma. IAM erişimini gerekli parameter ARN'leriyle sınırlandır; AWS-managed key ayrı key policy izolasyonu sağlamaz.
- İlk `foundation` apply, RDS oluşturulmadan önce eksik yönetici parolasını üretip SSM’e kaydeden hazırlığı çağırır. RDS hazır olduğunda uygulama rolleri için eksik bağlantı URL'lerini SSM `SecureString` olarak oluştur. Migration ve runtime için ayrı writer URL'leri, replica için reader URL'si kullan. Her rol için servis kısıtlarına uyan kriptografik güvenli rastgele 32 karakterlik parola üret. Mevcut secret'ları koru. Operatör URL'lerdeki parolaları RDS üzerinde rollerine atar. Harici servis credential'larını bir defaya mahsus güvenli şekilde SSM'e ekle.
- Secret değerleri Git, image, log, state veya saved plan'a yazılmaz. `ephemeral.aws_ssm_parameter` ve RDS `master_password_wo` kullan. Rotation yapılmadığı sürece write-only version değerleri sabit kalır. IaC yalnız gerekli referansları yönetir. Credential rotation ve rotation workflow'u kapsam dışıdır.
- ECS execution role ilgili SSM bağlantı URL'sini container'a aktarır. Migration task'ına yalnız `app_migration`, API'ye `app_runtime` ve varsa `app_replica` URL'sini ver. Yönetici parolasına erişimi altyapı kurulumu ve yetkili veritabanı operatörüyle sınırlandır.

### 2.3. ECR, audit ve kaynak korumaları

- Production ECR deposunda immutable tag ve Basic Scanning scan-on-push etkinleştir; Enhanced Scanning/Inspector kullanma. CloudTrail temel audit'i, bütçe ve anomaly kontrollerini kur.
- Normal in-place update ve stateless replacement otomatik uygulanabilir. PostgreSQL cluster, üç Valkey replication group ve kalıcı veri içeren S3 bucket gibi korunan kaynakların otomatik delete/replacement işlemlerini engelle.
- Saved plan JSON (`terraform show -json`) içindeki `resource_changes[].change.actions` alanında `delete` içeren işlemleri (her iki replacement sırası dahil) tespit et; normal apply öncesinde dur. [Terraform JSON plan formatı](https://developer.hashicorp.com/terraform/internals/json-format).
- Genel `prevent_destroy` politikası veya genel amaçlı otomatik database replacement/restore mekanizması oluşturma. Ayrı manuel teardown akışında gerekli yedekleri doğrula, korumaları kontrollü kaldır; gerçek replacement gerektiğinde restore ve veri doğrulaması tamamlanmadan eski kaynağı silme.

### 2.4. PostgreSQL

RDS for PostgreSQL Multi-AZ DB Cluster: üç farklı AZ'de bir writer ve iki okunabilir reader, automatic failover. Ayrı read replica oluşturma. Semisynchronous replication kullan; reader lag kabul edilir.

- `DATABASE_URL`: API için `app_runtime`, Migration task'ı için `app_migration` ile writer endpoint. API bu bağlantıyı yazma, transaction, tutarlılık veya güvenlik gerektiren okumalar, cacheable queries ve pg-boss için kullanır.
- `DATABASE_REPLICA_URL`: API için `app_replica` ile ortak reader endpoint; yalnız lag toleranslı presentation reads. Sorguları instance endpoint'lerine yönlendirme. Failover sonrası aynı endpoint'lerle kopan bağlantıları yeniden kur.
- Encryption at rest, backup/PITR ve deletion protection etkin olsun. Ayrı `app_migration`, `app_runtime`, `app_replica` rolleri kullan ve parola doğrulamasını zorunlu kıl. Runtime'a DDL/master yetkisi verme.
- İlk deployment'ta ECS → RDS bağlantıları private ağ içinde TLS olmadan kurulur. DB cluster parameter group'ta `rds.force_ssl=0` ayarla. PostgreSQL portuna yalnız API, Migration task'ı ve operatör CloudShell VPC security group'larından erişim ver. [AWS RDS PostgreSQL bağlantı ayarları](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)

| Parametre                                       | Değer                                |
| ----------------------------------------------- | ------------------------------------ |
| Engine                                          | PostgreSQL 18.7                      |
| Instance                                        | `db.c6gd.medium` (1 vCPU, 2 GiB RAM) |
| Deployment                                      | Multi-AZ DB Cluster, 3 instance      |
| Storage type                                    | `gp3`                                |
| Allocated storage                               | 20 GiB / instance (API minimumu)     |
| IOPS                                            | 3.000 / instance (API minimumu)      |
| Throughput                                      | AWS tarafından belirlenir            |
| `max_connections`, `shared_buffers`, `work_mem` | AWS varsayılanları                   |

- 6 Aralık 2026 tarihli kullanıcı tarafından çalıştırılan `describe-orderable-db-instance-options` çıktısı, `eu-north-1` bölgesinde PostgreSQL 18.7 + `db.c6gd.medium` + `gp3` + `SupportsClusters=true` uyumluluğunu ve 20 GiB / 3.000 IOPS ayrı alt sınırlarını doğruladı. Engine desteğini deployment öncesinde yeniden kontrol et.
- [gp3 storage rehberi](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html) ve [CreateDBCluster API](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_CreateDBCluster.html) IOPS/storage oranı konusunda farklı genel sınırlar belirtiyor. 20 GiB / 3.000 IOPS kombinasyonunu oluşturma sırasında doğrula; cluster API 50 IOPS/GiB üst sınırını uygularsa minimum 60 GiB gerekir. Değişiklik gerekirse onay al; ayrı alt sınırları birlikte geçerlilik garantisi sayma.

### 2.5. Valkey

İlk API yayınında `service` state'i ile Stockholm (`eu-north-1`) bölgesinde node-based ElastiCache for Valkey kur. Engine `valkey`, engine sürümü `9.1`, custom parameter group ailesi `valkey9` olarak hedeflenir. Deployment öncesinde engine ve node type kombinasyonunu bölgede doğrula. [Pre-Deployment Plan, bölüm 12](1-pre-deployment.md#12-valkey-sürümü-ve-elasticache-uyumluluğu) · [AWS parameter group aileleri](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/ParameterGroups.Engine.html)

- Cache, session ve rate limiting için üç bağımsız replication group; her grupta bir primary ve farklı AZ'de replica (`cache.t4g.micro`, toplam altı node; node başına 2 burstable vCPU ve 512 MiB RAM). Multi-AZ ve Automatic Failover etkin; cluster mode disabled, DB 0. Yalnız primary endpoint üzerinden okuma/yazma; reader endpoint kullanılmaz.
- Encryption at rest ve ayrı key namespace'leri kullan. İlk deployment'ta ECS → ElastiCache bağlantıları private ağ içinde TLS ve Valkey kimlik doğrulaması olmadan kurulur. ElastiCache security group'unda Valkey portuna yalnız uygulama ECS security group'undan erişim ver. AWS'de `AUTH` ve RBAC, aktarım şifrelemesi gerektirir. [ElastiCache AUTH](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/auth.html) · [ElastiCache RBAC](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Clusters.RBAC.html)
- Standart asenkron replication kullan ve etkin durability modunun `disabled` olduğunu doğrula. Failover sırasında kısa kesinti ve onaylanmış yazı kaybı mümkündür. Cache kesintisinde graceful degradation, session/rate-limit kesintisinde fail-closed davranışını koru. Recovery tasarımında revocation ve rate-limit tutarlılığını koru. [ElastiCache durability ayarları](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Durability.Configuring.html)
- Gelecekteki AWS development topolojisi: tek instance, üç mantıksal store, ortak `noeviction`; şimdi oluşturma.
- Custom Parameter Group üzerinden `reserved-memory-percent=50`; efektif `maxmemory` yaklaşık 256 MiB/node (gerçek engine değerini doğrula), `maxmemory-samples` AWS varsayılanı (3). `maxmemory` doğrudan ayarlanabilir varsayma.
- Cache: `allkeys-lru`; session ve rate limiting: `noeviction`. Bellek doluluğu, rejected commands, eviction ve CPU credit metriklerini izle.

### 2.6. Backup ve recovery yapılandırması

- RDS Multi-AZ DB Cluster: `backup_retention_period = 7`; AWS-native otomatik günlük backup, PITR ve deletion protection etkin. `skip_final_snapshot = false`; kontrollü silmede benzersiz final snapshot identifier sağla.
- Valkey cache için `snapshot_retention_limit = 0`, session ve rate-limit için `snapshot_retention_limit = 7` kullan.

| Kaynak            | Backup window (UTC) | Maintenance window (UTC) |
| ----------------- | ------------------- | ------------------------ |
| PostgreSQL        | `01:00-01:30`       | `sun:03:00-sun:04:00`    |
| Valkey Session    | `01:30-02:30`       | `sun:04:00-sun:05:00`    |
| Valkey Rate Limit | `02:30-03:30`       | `sun:05:00-sun:06:00`    |
| Valkey Cache      | Kapalı              | `sun:06:00-sun:07:00`    |

- Single-region, Multi-AZ ve backup/restore yaklaşımını kullan; gerekli backup/recovery runbook'unu hazırla. Ayrı backup bucket, cross-region replication, AWS Backup ve özel backup/restore otomasyonu oluşturma. Otomatik retention manuel/final snapshot'ları silmez. RPO/RTO ve ayrıntılı operasyonel recovery politikaları bu planın kapsamı dışındadır.

### 2.7. S3 asset bucket

Uygulamanın asset bucket’ını ilk API yayınında `service` state’i oluşturur.

- Private, environment bazlı S3 Standard bucket; Block Public Access, encryption, versioning. Bucket yalnız CDN üzerinden sunulabilir dosyaları içerir; hassas dosyalar ayrı private bucket'ta tutulmalı.
- Doğrudan S3 presigned upload (maksimum 5 dakika); URL ve signed header'ları değiştirme. ECS task role yetkilerini gerçek storage operasyonları ve gerekli prefix'lerle sınırlandır; conditional write/overwrite korumasını multipart ve copy işlemlerini bozmadan doğrula.
- CORS: gerçek frontend origin allowlist, `PUT`, upload sözleşmesindeki header'lar, exposed `ETag`, preflight max age 300s.

| S3 lifecycle                  | Değer    |
| ----------------------------- | -------- |
| Pending avatar expiration     | 7 gün    |
| Incomplete multipart abort    | 1 gün    |
| Noncurrent version expiration | 7 gün    |
| Expired delete marker cleanup | Enabled  |
| Permanent object expiration   | Disabled |

- Pending lifecycle süresinin invitation/upload ve background job yaşam döngülerine uygunluğunu doğrula; halen referans verilen object'leri silme. Permanent object temizliğinin sahibi uygulamadır. CDN ve cache configuration'ı Bölüm 3.5'te uygulanır.

## 3. Release altyapısı

İlk Migration task tanımı `foundation` apply sırasında kaydedilir. İlk `service` apply işlemini, operatör veritabanı hazırlığını tamamladıktan sonra deployment workflow’u yapar.

### 3.1. Container images

- ECS Fargate Linux ARM64; API ve pg-boss worker aynı service/task içinde. AWS production kapasitesini lokal/CI configuration'ına taşıma; ölçülmüş ihtiyaç olmadan kaynakları büyütme. NestJS production ve ayrı migration image'ını aynı commit'ten üret. Lokal production rehearsal ve gelecekteki AWS development aynı production-grade image yapısını kullanır.
- Collector ve Fluent Bit image/configuration'larını mevcut hazırlık planına uygun kullan. Container'ları non-root çalıştır; gereksiz Linux capabilities kaldır, uygulama ve sidecar uyumluluğunu doğrula.
- Foundation’ın hazırladığı ECR release deposunda her imajı türü ve tam commit SHA’sıyla etiketle (ör. `migration-<sha>`). ECS revision’larında immutable digest kullan. Build adımı aynı etiketi bulursa digest’i kullanır, eksik imajı derleyip yükler. ECR cleanup: untagged image 7 gün, aktif ve önceki 5 başarılı release hedefini koru; lifecycle policy'nin aktif veya rollback digest'lerini silmediğini doğrula.

### 3.2. PostgreSQL erişimi ve Migration task'ı

- Yetkili operatör, RDS VPC'sinde NAT erişimli private subnet ve ayrı security group ile CloudShell VPC oturumu açar. Aynı VPC'deki RDS writer'a `psql` üzerinden bağlanır. Rol kurulumu, parola ataması ve nesne grant'leri bu oturumdan yapılır. [Operatör kılavuzu](postgresql/README.md) · [AWS CloudShell VPC](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html)
- Terraform, [migration image](1-pre-deployment.md#11-migration-image) için bir standalone Fargate task definition, private ağ erişimi ve gereken IAM izinlerini kurar. Container, SSM'den aldığı writer URL'siyle `app_migration` olarak `npm run db:migrate:init` çalıştırır. Migration task'ını ilk sürümde operatör ECS konsolundan, sonraki sürümlerde deployment workflow'u `ecs:RunTask` ile başlatır. Deployment yetkisini ilgili cluster, Migration task definition ve gereken `iam:PassRole` izinleriyle sınırlandır.
- Başarı için ECS task'ının durmasını ve Migration container'ının exit code `0` vermesini bekle. Task başlatma hatası, eksik exit code veya başarısız migration API rollout'unu durdurur. [ECS RunTask](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RunTask.html) · [ECS tasks-stopped](https://docs.aws.amazon.com/cli/latest/reference/ecs/wait/tasks-stopped.html)
- Zorunlu `INITIAL_ROOT_EMAIL` ortam değişkenini her yayında tüm API task'larında aynı adrese ayarla. Veritabanı hazırlığından sonra NestJS API startup'ı bu adres admin hesaplarında kayıtlı değilse mevcut admin davet akışını başlatır. [Pre-Deployment Plan, bölüm 13](1-pre-deployment.md#13-initial-root-provisioning)
- One-off task: 0,5 vCPU (`cpu: 512`), 1.024 MiB RAM. Log forwarding dahil kapasiteyi doğrula (Bölüm 4.2).

### 3.3. ECS task template ve kaynak yönetimi

Task başına 1 vCPU (`cpu: 1024`), 2.048 MiB RAM (`memory: 2048`), varsayılan 20 GiB task-local ephemeral storage. `memoryReservation` tanımlama.

| Container               | CPU units |                   Hard memory limit |
| ----------------------- | --------: | ----------------------------------: |
| NestJS                  |       870 | Tanımlanmayacak; ortak task belleği |
| OpenTelemetry Collector |        77 |                             256 MiB |
| Fluent Bit              |        77 |                             256 MiB |

- CPU değerleri göreli paylaşım ağırlığıdır. [Fargate dokümantasyonu](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html) container CPU toplamının task CPU değerinden düşük olmasını belirttiğinden, 870/77/77 dağılımını task definition kaydında doğrula; API reddederse değişiklik için onay al.
- NestJS için container-level `memory` tanımlama. Sidecar hard limitleri rezerv değildir. NestJS ve FireLens log driver ortak task belleğini dinamik kullanır; sabit log driver RAM bütçesi ayırma. Image katmanları, yazılabilir alanlar ve telemetry buffer'ları ortak ephemeral storage alanındadır. Gerçek log boyutu, yük ve backpressure sırasında toplam bellek tüketimini doğrula; 2 GiB yetersizse kullanıcı onayıyla kapasiteyi yeniden değerlendir. OOM nedeniyle essential container durursa task değiştirilir.

| Bileşen        | Parametre                               |    Değer |
| -------------- | --------------------------------------- | -------: |
| NestJS         | `NODE_OPTIONS=--max-old-space-size=768` |  768 MiB |
| NestJS         | `HEALTH_HEAP_LIMIT_MB`                  |      600 |
| NestJS         | `HEALTH_RSS_LIMIT_MB`                   |     1024 |
| OTel Collector | `GOMEMLIMIT`                            | `160MiB` |
| OTel Collector | `memory_limiter.limit_mib`              |      200 |
| OTel Collector | `memory_limiter.spike_limit_mib`        |       40 |
| OTel Collector | `memory_limiter.check_interval`         |     `1s` |

- Heap/RSS eşikleri readiness/status kontrollerine aittir; liveness bağımsız kalır. Collector soft limit 160 MiB'dir; Go memory target ve memory limiter OOM garantisi vermez. Telemetry buffer kullanımı ve ortak task RAM kapasitesiyle uyumluluğu doğrula.

#### Database connection pool

| Environment variable         | Değer |
| ---------------------------- | ----: |
| `DATABASE_POOL_SIZE`         |    10 |
| `DATABASE_REPLICA_POOL_SIZE` |    10 |
| `JOB_QUEUE_POOL_SIZE`        |    15 |
| `DATABASE_CONNECT_TIMEOUT`   |    2s |
| `DATABASE_STATEMENT_TIMEOUT` |    4s |
| `DATABASE_QUERY_TIMEOUT`     |    5s |
| `DATABASE_IDLE_TIMEOUT`      |   30s |
| `DATABASE_MAX_LIFETIME`      | 1800s |

- Mevcut worker concurrency ve batch size değerlerini koru. Queue pool, sekiz transactional worker ve dedicated LISTEN/NOTIFY bağlantısı dahil diğer queue işlemlerini karşılamalı; pool bekleme süresini doğrula.

#### Database connection budget

Task başına writer pool üst sınırı 25 (primary 10 + job queue 15), reader pool üst sınırı 10.

| Senaryo                  | Task | Writer | Reader toplamı |
| ------------------------ | ---: | -----: | -------------: |
| Normal çalışma           |    2 |     50 |             20 |
| Maksimum autoscaling     |    3 |     75 |             30 |
| Normal rolling release   |    3 |     75 |             30 |
| Maksimum rolling release |    4 |    100 |             40 |

- Bunlar teorik application pool üst sınırlarıdır, kesin toplam DB bağlantı sayısı değildir. Migration, yönetim, AWS/sistem ve ayrılmış bağlantıları, kapanan task'ların bağlantılarını ve bağlantıların reader'lar arasında dengesiz dağılımını ayrıca hesaba kat. Tek reader kalması durumunda reader bütçesini karşıla.
- Production trafiğini açmadan writer ve reader'larda gerçek `max_connections`, `reserved_connections` ve `superuser_reserved_connections` değerleri ile kullanılabilir kapasiteyi doğrula. Yetersizlik halinde kapasite veya pool değişikliği için onay al. Pool saturation ve kaynak baskısını Post-Deployment Plan kapsamında ölç.

### 3.4. ECS service, autoscaling ve health check

Terraform AWS altyapısı, ECS service, task template (CPU/RAM/container configuration) ve autoscaling politikalarını yönetir. CD image digest ile task definition revision kaydeder ve rolling deployment yapar; template değişikliğinde yeni revision oluşturur. İlk desired count Terraform'a, çalışma zamanındaki desired count Application Auto Scaling'e aittir. ECS service için `ignore_changes = [task_definition, desired_count]` kullan.

#### Autoscaling

| Parametre                            | Değer                           |
| ------------------------------------ | ------------------------------- |
| Capacity provider                    | `FARGATE`                       |
| Minimum task                         | 2                               |
| Initial desired count                | 2                               |
| Maximum task                         | 3                               |
| Availability Zone rebalancing        | Enabled                         |
| ALB sticky sessions                  | Disabled                        |
| Scaling policy                       | Target Tracking                 |
| `ECSServiceAverageCPUUtilization`    | %60                             |
| `ECSServiceAverageMemoryUtilization` | %70                             |
| Scale-out cooldown                   | 60s                             |
| Scale-in cooldown                    | 300s                            |
| Metric resolution                    | 60s (AWS-native ECS metrikleri) |

- Üç AZ'deki private subnet'leri kullan; iki task'ın farklı AZ'lere yerleşmesini hedefle. Üçüncü task ile üç AZ'ye dağılımı dengele.
- CPU veya RAM politikalarından biri scale-out isterse büyüt; scale-in için etkin politikaların tamamı scale-in istemeli. Deployment sırasında scale-in askıya alınır, scale-out devam edebilir.
- Queue backlog, ALB request count, HTTP latency ve PostgreSQL bağlantılarına dayalı autoscaling ile custom scaling metrics kullanma. Queue bekleme süresi, latency ve database saturation sinyallerini Grafana'da izle. AWS-native CloudWatch metrikleri ve target tracking alarmları kullan; Container Insights ekleme.

#### Rolling deployment

| Parametre                         | Değer                     |
| --------------------------------- | ------------------------- |
| Deployment controller             | `ECS`                     |
| Deployment strategy               | `ROLLING`                 |
| `minimumHealthyPercent`           | 100                       |
| `maximumPercent`                  | 150                       |
| Deployment Circuit Breaker        | Enabled                   |
| Circuit Breaker failure threshold | AWS tarafından hesaplanır |
| Automatic rollback                | Enabled                   |
| Early Success Criteria (`enable`) | `false`                   |

- Deployment sırasında hedef sağlıklı task sayısını koru; desired count 2 iken 3, 3 iken 4 task'lık rolling kapasiteye izin ver. Maximum değeri aşağı, minimum değeri yukarı yuvarlanır. Bu ayarlar kesintisizliği mutlak garanti etmez.
- Deployment başarı kriteri: yeni service revision hedef task sayısına ulaşmalı, task'ların tamamı sağlıklı olmalı, eski revision task'ları kaldırılmalı ve rollback tetiklenmemeli. Erken başarı kullanma. [AWS Early Success Criteria](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/early-success-criteria.html).
- Startup ve health check hatalarında Circuit Breaker eşiklerine göre deployment başarısız sayılır ve son başarılı deployment'a otomatik dönülür.

#### Health check

| Parametre           | ECS Container                   | ALB Target Group        |
| ------------------- | ------------------------------- | ----------------------- |
| Protokol            | HTTP (loopback)                 | HTTP                    |
| Endpoint            | `/api/health/live`              | `/api/health/live`      |
| Interval            | 30s                             | 10s                     |
| Timeout             | 10s                             | 5s                      |
| Unhealthy threshold | `retries: 3`                    | 2                       |
| Healthy threshold   | —                               | 2                       |
| Start period        | 5s                              | —                       |
| Başarı koşulu       | Health check komutu exit code 0 | `Matcher.HttpCode: 204` |

- `healthCheckGracePeriodSeconds=60`. ECS scheduler başlangıçtaki başarısız health check sonuçlarını bu süre boyunca dikkate almaz; kontroller devam eder. Yeni kaydedilen ALB target için ilk başarılı kontrol yeterlidir; healthy threshold iyileşen unhealthy target için geçerlidir.
- ECS task definition'da health check'i açıkça tanımla. Liveness, bağımlılık kontrolü yapmadan `204 No Content` döndürür. ALB Target Group başarı kodunu `204` olarak ayarla. Readiness ve status endpoint'lerini otomatik task replacement'a bağlama; `/api/health/ready` ve `/api/health/status` inceleme için kullanılabilir. Docker health check de `/api/health/live` kullanır. Startup ve sağlık kontrolü sürelerini çalışma zamanında doğrula.

#### Connection draining ve graceful shutdown

| Parametre                                  | Değer      |
| ------------------------------------------ | ---------- |
| ALB `deregistration_delay.timeout_seconds` | 30s        |
| NestJS container `stopTimeout`             | 60s        |
| pg-boss graceful shutdown timeout          | Mevcut 30s |

- ALB deregistration ile yeni trafiği durdur, mevcut isteklerin tamamlanmasına süre tanı. NestJS SIGTERM sonrasında graceful shutdown uygulasın; pg-boss 30s kapanış bütçesi NestJS'in 60s süresine dahildir. Süreler üst sınırlardır; tamamlanamayan container zorla sonlandırılabilir. Sidecar kapanış sırası ve timeout değerleri Bölüm 4.2'de belirlenir. HTTP ve job shutdown davranışını Post-Deployment Plan kapsamında doğrula.

### 3.5. Domain, ingress ve asset delivery

- Cloudflare DNS Only ve iki bağımsız CloudFront distribution kullan. DNS ve ACM DNS validation kayıtlarını Terraform yönetir; otomatik sertifika yenilemesi için validation kayıtlarını koru. Viewer sertifikaları `us-east-1`, API origin sertifikası `eu-north-1`; viewer TLS policy `TLSv1.2_2025`, HTTPS zorunlu, HSTS ve Shield Standard.

| Hostname                                 | Origin / erişim                                                      |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `nestjs-skeleton.ersinkaraer.com`        | CloudFront VPC Origin → internal ALB (HTTPS) → NestJS (private HTTP) |
| `nestjs-skeleton-assets.ersinkaraer.com` | CloudFront OAC → private S3 asset bucket                             |

- API: `CachingDisabled`, `AllViewer` origin request policy, tüm API HTTP method'ları; Authorization, header, cookie ve query forwarding. Configurable error caching TTL `0`, custom error page/response dönüşümü yok. NestJS HTTP cache ve Redis cache sözleşmelerini koru. ALB origin sertifikası API hostname ile eşleşmeli; ALB inbound erişimini CloudFront VPC Origin service-managed security group ile sınırlandır. ALB XFF processing `append`; `TRUST_PROXY` için doğrulanmış ALB/CloudFront proxy CIDR'lerini kullan, tüm proxy'lere güvenme. Gerçek client IP ve sahte XFF ile rate-limit bypass engelini AWS üzerinde doğrula.
- ALB → NestJS trafiği için target group ve health check protokollerini `HTTP` olarak ayarla. ECS security group'unda NestJS portuna yalnız ALB security group'undan erişim ver. CloudFront origin bağlantısındaki TLS, internal ALB'de sonlanır.
- CloudFront OAC yalnız ilgili distribution ARN'ine ve bucket içindeki tüm object'lerde `s3:GetObject` iznine sahip; viewer method'ları `GET`/`HEAD`. Avatar prefix'leriyle sınırlama, CDN'e yazma/silme/list yetkisi verme. Pending ve permanent avatar delivery desteklenir; `no-store` erişim kontrolü değildir, mevcut erişim sözleşmesini koru.

| Asset cache policy        | Değer                                                                            |
| ------------------------- | -------------------------------------------------------------------------------- |
| Minimum TTL / Default TTL | 0 / 0 saniye                                                                     |
| Maximum TTL               | 31.536.000 saniye (1 yıl)                                                        |
| Cookies / Query strings   | Cache key'e dahil etme                                                           |
| Cache-Control override    | Yok                                                                              |
| Pending avatar            | Uygulamanın `no-store` metadata'sı; cache yok                                    |
| Permanent avatar          | Uygulamanın `public, max-age=31536000, s-maxage=31536000, immutable` metadata'sı |

- Asset cache politikasının sahibi uygulamadır; CloudFront S3 object metadata'sındaki `Cache-Control` değerlerine uyar. Benzersiz immutable object key'leri nedeniyle normal avatar değişiminde invalidation gerekmez; acil içerik kaldırmada CDN/browser cache etkisini dikkate al. Asset hata cache'inin pending object delivery'yi engellemediğini doğrula.
- [Issue #19](https://github.com/ersinware/nestjs-skeleton/issues/19) kapsamındaki erişim, upload, conditional write, cache ve lifecycle sözleşmelerini gerçek AWS üzerinde Post-Deployment Plan kapsamında doğrula.

## 4. CI/CD ve observability

### 4.1. CI/CD configuration

Mevcut CI ve branch stratejisini koru; yeni CI/test pipeline oluşturma. Infrastructure ve application workflow’larını ayır. İlk production deployment'ını Bölüm 5'e göre tamamladıktan sonra release kapsamındaki bir `main` push'u, aynı commit için CI başarılı olduğunda otomatik production deployment başlatır. Normal release'ler için merge sonrası ek manuel onay yoktur.

| Tetikleyici                            | CI              | Deployment                                                                                  |
| -------------------------------------- | --------------- | ------------------------------------------------------------------------------------------- |
| `development` push                     | Path eşleşirse  | Hayır                                                                                       |
| `main` push                            | Path eşleşirse  | İlk yayın tamamlandıktan sonra başarılı CI ve release kapsamındaki değişikliklerle otomatik |
| `development` veya `main` hedefli PR   | Path eşleşirse  | Hayır                                                                                       |
| Herhangi bir branch üzerinde manuel CI | Evet            | Hayır                                                                                       |
| `main` üzerinde manuel deployment      | Başarılı olmalı | İlk API yayını veya normal production deploy                                                |
| Diğer push ve PR hedefleri             | Hayır           | Hayır                                                                                       |

- Çalışma branch'i → PR → `development` → production image ile lokal doğrulama → PR → `main`. Korunan branch'lere yalnızca PR ile merge edilir. CI sonuçlarını merge yetkisine sahip kişi değerlendirir. Mevcut `npm run audit` (`audit-ci`) CI ve pre-push kontrolünü koru.
- Native branch/path filtrelerini ve Terraform plan/apply mekanizmasını kullan; docs-only değişiklikler release tetiklemez. Özel değişiklik tespit veya latest-wins kodu geliştirme.
- `terraform fmt -check`, `terraform validate`; başarılı CI sonrası saved plan → Bölüm 2.3'teki plan kontrolü → otomatik apply. Yalnız değişen kaynakları güncelle. Scheduled drift detection/remediation workflow oluşturma.
- Aynı branch için bir seferde tek pipeline run; farklı branch'ler birbirini kilitlemez. Production değişikliği yapan infrastructure, migration, application release, rollback ve teardown akışları ortak `production` concurrency grubunu kullanır; tüm mutating aşamalar bitene kadar kilit korunur. Ek locking kodu geliştirme.

```yaml
concurrency:
    group: production
    cancel-in-progress: false
    queue: max
```

- Native kuyruk: aynı grupta bir çalışan ve en fazla 100 bekleyen run; sıra kuyruğa giriş zamanına göre, commit sırası garantisi yoktur. [GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
- CI'ın branch bazlı `cancel-in-progress: true` ayarı korunur. Production workflow'u çalışırken yeni bir release kuyruğa girer. Manuel iptal veya timeout olursa GitHub workflow durumu ECS task'ının durduğunu göstermez. Yeni migration başlatmadan önce önceki task'ın durduğunu doğrula.
- `agent/data-and-state.md` için geliştirme kuralı: Drizzle schema değişikliklerini rolling deployment ve rollback ile uyumlu aşamalara böl (expand/contract). Migration'ları Drizzle ile üret, manuel yazma; eski sürümün ihtiyaç duyduğu schema'yı uyumlu release tamamlanmadan kaldırma. Gerekli backfill ayrı değerlendirilir. Ek expand/contract otomasyonu geliştirme.

### 4.2. Telemetry configuration

Mevcut Grafana Cloud stack, plan (free-tier hedefi), retention, sampling ve diğer configuration değerlerini koru; yeni stack oluşturma. Sentry mevcut exception tracking için kalır. CloudWatch Logs, dashboard ve Container Insights yok; gerekli AWS-native metrikler ve autoscaling alarmları istisnadır.

#### Erişim ve gönderim

| Container               | Access Policy scope             |
| ----------------------- | ------------------------------- |
| OpenTelemetry Collector | `metrics:write`, `traces:write` |
| Fluent Bit              | `logs:write`                    |

Production için ayrı Grafana Cloud Access Policy token'larını ilgili stack ile sınırlandır; SSM `SecureString` üzerinden yalnız ilgili container'a aktar. Okuma veya configuration yönetim yetkisi verme; one-off Fluent Bit aynı log token'ını kullanır. Email provider, sender domain/DNS, email bağlantıları ve Sentry ayarlarında yeni değişiklik yoktur.

- NestJS ve Collector stdout/stderr logları ECS `awsfirelens` üzerinden aynı task içindeki Fluent Bit'e aktarılır. Loki output'u `docker/fluent-bit/firelens.conf` dosyasından yükle. `Flush` varsayılan 1s olarak kalır.
- NestJS metrics ve traces, aynı task içindeki Collector'a OTLP/HTTP ile push edilir. `src/tracing.ts` içindeki `exportIntervalMillis: 15000` override'ını kaldır; SDK varsayılan metrics export interval (60s) ve trace batch schedule delay (5s) kullanılır.
- Collector'dan Grafana'ya gönderim için exporter-level batching kullan; destekleyen sürümde etkinleştir, varsayılan batch parametrelerini değiştirme (flush timeout 200ms). Ayrı batch processor ile çift batching yapma. 200ms, veriler hazır olduğunda toplu gönderim için bekleme süresidir; periyodik metrics üretim aralığı veya teslimat garantisi değildir.
- Belirtilmeyen performans ve dayanıklılık parametrelerini varsayılan bırak. Seçilen image sürümündeki varsayılan ve parametre desteğini doğrula.
- Collector container'ında `OTEL_COLLECTOR_LISTEN_ADDRESS=127.0.0.1:4318` ayarla. Aynı task içindeki NestJS OTLP/HTTP receiver'a bu adresten erişir. Duplicate ingestion yok; `otelSDK.shutdown()` çağrısını koru ve uygulama kapanışıyla koordine et. Ortak forwarding politikasını `agent/observability.md` içinde belgele; lokal/CI için production tuning zorunlu değildir.

#### OpenTelemetry Collector

| Parametre                                  | Karar                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `sending_queue.storage`                    | `file_storage` (task-local ephemeral disk)                                   |
| `file_storage.max_size`                    | 268435456 byte (256 MiB / bbolt dosyası)                                     |
| `sending_queue.num_consumers`              | 2                                                                            |
| `queue_size`, `sizer`, `block_on_overflow` | Varsayılan (1000 request, `requests`, `false`; seçilen sürümle doğrula)      |
| `file_storage.fsync`                       | Varsayılan; özel override yok                                                |
| `retry_on_failure`                         | Enabled; `initial_interval: 1s`, `max_interval: 30s`, `max_elapsed_time: 0s` |

- Metrics ve traces için ayrı persistent exporter queue dosyaları kullan; nominal dosya bütçesi toplam 512 MiB. Disk dosya limiti queue'daki kullanılabilir veri kapasitesiyle birebir aynı değildir. Queue veya dosya limiti dolduğunda yeni telemetry reddedilebilir. Bölüm 3.3'teki `GOMEMLIMIT`, memory limiter ve 256 MiB hard memory limit korunur.

#### Fluent Bit / FireLens

- ARM64 log-router image'ını `docker/fluent-bit/` context'iyle build et. ECS container tanımında `firelensConfiguration.type: fluentbit` ve `user: "10002:10002"` belirt. Fargate üzerinde ECS'nin socket dizinini bu UID'ye verdiğini doğrula. Log driver için `awsfirelens` kullan ve Loki output'unu driver options üzerinden ikinci kez tanımlama.
- Log router'a `GRAFANA_CLOUD_LOKI_HOST` (yalnız hostname), `GRAFANA_CLOUD_LOKI_INSTANCE_ID`, `OTEL_SERVICE_NAME` ve `DEPLOYMENT_ENVIRONMENT_NAME` değerlerini runtime'da ver. `GRAFANA_CLOUD_LOKI_TOKEN` değerini SSM SecureString üzerinden yalnız log router'a aktar. Service ve environment değerlerini uygulamanın OpenTelemetry resource değerleriyle eşleştir.
- Production'da Fluent Bit'i deployment ana config'iyle başlat. Ana config, ECS'nin `/var/run/fluent.sock` socket'i için tek bir `forward` input tanımlar ve Loki filtresi/output'unu içeren `/fluent-bit/etc/firelens.conf` dosyasını include eder. Bu modda ECS'nin ürettiği `/fluent-bit/etc/fluent-bit.conf` dosyasını yükleme. Task definition'da sadece `command` ile config yolunu seç; parser dosyasını yükleyen image entrypoint'ini koru. [AWS FireLens input ayarları](https://aws.amazon.com/blogs/containers/how-to-set-fluentd-and-fluent-bit-input-parameters-in-firelens/)

| Parametre                         | Karar                                              |
| --------------------------------- | -------------------------------------------------- |
| `storage.type`                    | `filesystem`                                       |
| `storage.path`                    | `/var/lib/fluent-bit` (task-local ephemeral disk)  |
| `emitter_storage.type`            | `filesystem` (birleştirilen parçalı log kayıtları) |
| `storage.total_limit_size`        | `512M` (Loki output)                               |
| `storage.max_chunks_up`           | 8                                                  |
| `storage.sync`                    | Varsayılan (`normal`); override yok                |
| `scheduler.base`, `scheduler.cap` | 1s / 30s                                           |
| `Retry_Limit`                     | `no_limits`                                        |

- Filesystem buffering'in FireLens tarafından kullanılan gerçek input üzerinde etkin olduğunu doğrula; çakışan input oluşturma. Fluent Bit disk kuyruğu dolduğunda en eski chunk'lar atılabilir. `Flush`, backlog memory limit, workers ve diğer ayarlar varsayılan kalır. 8 chunk limiti toplam RAM tüketimi için kesin bir hard limit değildir; 256 MiB container limitiyle uyumluluğunu doğrula.
- Loki output için eklentinin hata sınıflandırmasını kullan. HTTP 401 ve 403, eklentinin yerleşik retry akışında kalır. Deployment sırasında `logs:write` yetkili token ile Grafana Cloud'a log gönderimini doğrula. [Fluent Bit Loki kaynak kodu](https://github.com/fluent/fluent-bit/blob/v5.1.4/plugins/out_loki/loki.c#L1868-L1924)
- NestJS ve Collector `awsfirelens` log driver ayarlarında `mode`, `log-driver-buffer-limit` ve `max-buffer-size` override etme; geçerli ECS varsayılanlarını kullan (non-blocking, 1048576 kayıt, 10 MiB). Varsayılan mod için account-level ayarı kontrol et. RAM buffer dolduğunda log kaybı mümkündür. Fluent Bit disk buffering, Grafana kesintileri sırasında ana koruma mekanizmasıdır.
- Collector ve Fluent Bit için nominal toplam disk buffer bütçesi yaklaşık 1 GiB'dir; queue formatı, metadata, dosya işlemleri, image katmanları ve diğer task dosyaları ortak disk alanını paylaşır. Bu sayı kesin toplam fiziksel disk tüketim sınırı veya kesinti toleransı değildir.

#### Container yaşam döngüsü ve one-off task'lar

- Sürekli çalışan ECS service'te NestJS, Collector ve Fluent Bit `essential: true` (varsayılan); container restart policy disabled (varsayılan). `restartAttemptPeriod` yapılandırma. Herhangi bir essential container durursa ECS task kapanır ve service yeni task başlatır. Grafana'nın erişilebilirliğini container health check şartı yapma; harici telemetry kesintisi tek başına task replacement tetiklememeli.
- Native ECS dependency mekanizmasıyla Fluent Bit → Collector → NestJS startup sırası ve ters shutdown sırası sağlanır. NestJS kapanış süresi için Bölüm 3.4'ü uygula; Collector varsayılan `stopTimeout: 30s`, Fluent Bit `Grace: 60s`, `stopTimeout: 70s` ve `storage.backlog.flush_on_shutdown: on`. Native best-effort kapanış kullan; tüm persistent backlog'un teslim edilmesini garanti etme.
- Migration task'ında tek sidecar olarak aynı Fluent Bit log-router configuration/image ile Grafana Loki'ye log gönder. Migration container'ı essential, log router non-essential olur ve native shutdown ordering ile kapanır. Bölüm 3.2'deki 0,5 vCPU / 1024 MiB task bütçesini log driver dahil doğrula.
- Fluent Bit diagnostic loglarını recursive logging oluşturmadan desteklenen native yöntemle ilet; seçilen image desteğini doğrula. Ayrı internal metrics pipeline veya monitoring endpoint'i kurma.
- Retry edilebilir hatalarda exponential backoff ve jitter ile sınırsız retry; non-retryable hatalarda normal hata davranışı. Farklı jitter algoritmaları ve sunucu retry talimatları nedeniyle bileşenlerin gerçek bekleme süreleri eşit olmayabilir. Bu politika SDK veya business retry davranışını değiştirmez. Kuyruk dolması, kalıcı hata veya task kaldırılması halinde gönderilmemiş telemetry kaybı kabul edilir. Task-local disk task değişiminden sonra kalıcı değildir; EFS, S3 telemetry arşivi, harici durable queue veya custom retry/shutdown mekanizması oluşturma.

#### AWS metric collection

- AWS servis metriklerini Grafana Cloud CloudWatch Metric Scrape ile al; desteklenen servislerde 2 dakika, diğerlerinde desteklenen aralık. IAM AssumeRole + External ID ile scoped read-only erişim sağla. Agent, Lambda, Firehose veya Metric Streams oluşturma. ECS autoscaling'in AWS-native 1 dakikalık metrikleri değişmez.
- Sidecar internal metrics collection yapma; Fluent Bit HTTP monitoring server veya bu amaçla Collector Prometheus receiver ekleme. Queue saturation ve dropped telemetry için otomatik metric alarmı garantisi yoktur. Dashboard, Grafana alert configuration ve 60 saniyelik public HTTPS Synthetic Monitoring Post-Deployment Plan'a aittir.

**Teknik referanslar:** [Collector exporter helper](https://github.com/open-telemetry/opentelemetry-collector/blob/main/exporter/exporterhelper/README.md), [Collector file storage](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/extension/storage/filestorage), [Fluent Bit service settings](https://docs.fluentbit.io/manual/administration/configuring-fluent-bit/yaml/service-section), [Fluent Bit buffering](https://docs.fluentbit.io/manual/administration/buffering-and-storage), [ECS FireLens buffer](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/firelens-docker-buffer-limit.html), [Grafana AWS metrics scrape](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-infrastructure/monitor-cloud-provider/aws/cloudwatch-metrics/).

## 5. İlk deployment

1. **Operatör, kendi bilgisayarında.** CI’ı geçen ilk `main` commit’inin temiz checkout’undan çalış. AWS IAM Identity Center kurulum profilini seç (`export AWS_PROFILE=<profil>`, `aws sso login`). Lokal AWS CLI, Terraform ve Linux ARM64 imaj üretebilen Docker Buildx gerekir. Repository kökünden planlanan Terraform giriş noktalarını çalıştır:

    ```sh
    terraform -chdir=infrastructure/bootstrap init
    terraform -chdir=infrastructure/bootstrap apply
    # Bootstrap yapılandırmasını oluşturulan S3 backend’e geçir.
    terraform -chdir=infrastructure/bootstrap init -migrate-state
    terraform -chdir=infrastructure/environments/production/foundation init
    terraform -chdir=infrastructure/environments/production/foundation apply
    ```

2. **Foundation apply ilk migration’ı hazırlar.** Bütçe kontrollerinden sonra ağ, RDS, rol bağlantı URL’leri, ECR ve ECS cluster hazırlanır. Terraform’un çağırdığı lokal build adımı, aynı AWS profiliyle ECR’a giriş yapar. İlk commit için root Dockerfile’ın `migration` target’ını ve `docker/fluent-bit/` context’ini `linux/arm64` için build edip ECR’a push eder. Terraform iki digest, migration writer URL’sinin SSM referansı ve Fluent Bit’in Loki ayarlarıyla ilk task revision’ını kaydeder. İlk revision aynı SHA’ya bağlı kalır. Sonraki release imajları ve revision’ları CD’ye aittir.
3. **Operatör, CloudShell VPC’de.** `psql` ile RDS writer’a yönetici olarak bağlan. [01-before-migration.sql](postgresql/01-before-migration.sql) içeriğini çalıştır ve rollere SSM’deki bağlantı parolalarını `\password` ile ata.
4. **Operatör, ECS konsolunda.** **Task definitions → Migration revision → Run task** ile ilk task’ı production cluster, private subnet ve Migration security group ile başlat. Container `npm run db:migrate:init` çalıştırır. Task durduğunda Migration container’ının exit code’u `0` olmalı.
5. **Operatör, CloudShell VPC’de.** Aynı writer üzerinde [02-after-migration.sql](postgresql/02-after-migration.sql) içeriğini çalıştır. Runtime rolünün writer erişimini ve replica rolünün reader üzerindeki izinlerini doğrula. [PostgreSQL operatör adımları](postgresql/README.md)
6. **Operatör, GitHub Actions’ta.** **Deployment → Run workflow** üzerinden `main` için ilk yayın modunu seç. Bu seçim SQL işlemlerinin tamamlandığını bildirir. Workflow, ilk başarılı production yayını henüz yokken bu modu kabul eder. CI’ı geçen workflow commit’i ile çalıştırılan ECS task revision’ındaki migration imajının commit’i eşleşmeli ve o task başarıyla bitmiş olmalı. Eşleşme veya başarı doğrulanamıyorsa yayını durdur.
7. **GitHub Actions ilk API yayınını yapar.** Manuel migration sonucunu kullanır, aynı commit’in Fluent Bit digest’ini alır, API (`production` target) ve Collector imajlarını yayınlar. `service` state’ini uygular, API’yi mevcut RDS’e bağlar ve ECS revision ile ALB sağlığını doğrular. Sonraki otomatik yayınlara geçiş için GitHub’daki ilk başarılı production deployment kaydını kullan. İlk yayın modu sonraki deploy’larda migration atlamak için kullanılamaz.

### Sonraki release'ler

- Başarılı `main` CI sonrasında production deploy tetiklendiğinde GitHub Actions, ortak production concurrency grubu içinde o commit’in mevcut ECR digest’lerini kullanır ve yalnızca eksik imajları yayınlar. Gerekli altyapı değişikliklerini uygular ve release’in Migration task revision’ını kaydeder.
- **Her production deploy’da** workflow ECS üzerinden `npm run db:migrate:init` çalıştırır. Migration path filtresi veya Git diff kontrolü ekleme. Drizzle kayıtlı geçmişe göre bekleyen migration’ları uygular. Ardından pg-boss migrate ve queue provisioning çalışır. İmajın ECR’da mevcut olması bu adımı atlatmaz. CI/E2E yalnızca geçici PostgreSQL servisini kullanır.
- Migration container’ı exit code `0` verince workflow API servisini yeni revision’a geçirir ve ECS/ALB sağlığını doğrular. Yeni nesneler ayrıca yönetici grant’i gerektiriyorsa release’i o noktada beklet; operatör CloudShell’de writer üzerinde grant’i uygulayıp doğruladıktan sonra aynı release’in API yayını devam eder.
- Terraform veya migration hatasında pipeline'ı durdur; otomatik tersine apply veya database downgrade yapma. ECS Circuit Breaker önceki başarılı revision'a otomatik döner. Uygulama rollback için önceki uyumlu revision/digest kullanılabilir; ilk release başarısızsa trafik açılmaz.
- Özel smoke test, smoke-test rollback veya release kayıt altyapısı oluşturma. AWS ECS/ALB health check, Circuit Breaker ve hedef revision doğrulamasını kullan; release geçmişi GitHub Actions, ECS ve ECR'nin mevcut kayıtlarında tutulur.
- Production trafiği açılmadan Bölüm 1'deki nihai maliyet, Bölüm 2'deki engine/storage kombinasyonları, Bölüm 3'teki task definition, pool/connection kapasitesi ve health kontrolleri, Bölüm 4'teki telemetry configuration uyumluluğu doğrulanmış olmalı. Sayısal limitler başlangıç kapasitesidir, OOM olmayacağı garantisi değildir.

### Tamamlanma kriterleri

- Terraform state ve altyapı yönetilebilir; yalnız `main` release alır. Operatörün rol kurulumu, migration, API bağlantı yetkileri, hedef ECS revision ve native deployment kontrolleri başarılı; HTTPS ingress, temel güvenlik ve telemetry forwarding etkin.
- Kapsamlı canlı ortam CPU/RAM, startup, migration, worker/pool saturation, telemetry kesintisi, HTTP/job shutdown, restore/failover/reconnect, storage (#19) ve güvenlik doğrulamaları Post-Deployment Plan kapsamında yapılır. Lokal doğrulama gerçek AWS davranışlarının tamamını kapsamaz.
- Test ve doğrulamalar tamamlandığında ücretli kaynaklar kredi sınırı içinde kontrollü kaldırılabilmeli; gerekli verilerin yedeği doğrulanmalı ve bootstrap state korunmalı.
