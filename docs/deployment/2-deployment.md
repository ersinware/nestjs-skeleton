# Deployment Plan — nestjs-skeleton

> **Güncellik ve Yaşam Döngüsü:** Bu dosya kalıcı bir ana plandır. Plan üzerinde çalışılırken tamamlanan başlık/adımlar (`[x]`), değişen kararlar, **Yapılanlar** ve **Kalanlar** anlık olarak işlenir; plan her zaman güncel durumu yansıtmalıdır. Kullanıcı onayı olmadan silinmez.

## Kapsam

İlk AWS production deployment'ı; Terraform/Terragrunt, GitHub Actions, deployment otomasyonu ve temel operasyonel güvenlik.

## Kapsam Dışı

Kapsamlı canlı ortam, restore/failover, storage ve güvenlik doğrulamaları [Post-Deployment Plan](3-post-deployment.md)'a aittir. İleri AWS security hardening her iki planın da dışında, daha sonraki bağımsız aşamada ele alınır.

## Genel Ön Koşul

[1-pre-deployment.md](1-pre-deployment.md) kapsamındaki hazırlıklar, mevcut CI ve branch korumaları tamamlanmış olmalıdır. Operatör rol ve grant SQL'ini CloudShell VPC üzerinden uygular. ECS Migration task'ı ortak migration komutunu çalıştırır.

---

## [x] 1. Bootstrap

### [x] 1.1. Ortam ve bütçe

#### Ön Koşul

[1-pre-deployment.md](1-pre-deployment.md) tamamlanmış olmalı.

#### Özet

Tek AWS hesabı (`eu-north-1`), `production` ortamı, 100 USD Free Plan kredi bütçesi ve On-Demand maliyet sınırları belirlenir; gelecekteki multi-account yapısına uyumlu modül parametreleri tanımlanır.

#### Amaç

Ek ödeme riski olmadan, üç AZ ve veri servislerinin HA topolojisini koruyarak kredi limiti dahilinde öngörülebilir bir production ortamı kurmak.

#### Kazanım

Netleşmiş kredi/maliyet tavanı, saatlik maliyet hesabı ve ileride yeniden yazım gerektirmeden multi-account yapıya genişleyebilen Terraform modül tasarımı.

#### Teknik Kararlar

| Parametre     | Değer                                       |
| ------------- | ------------------------------------------- |
| AWS account   | Tek hesap (`Free Plan`, kredi korumalı)     |
| Region        | Stockholm (`eu-north-1`)                    |
| Environment   | `production`                                |
| Toplam kredi  | 100 USD _(15 Aralık 2027'ye kadar geçerli)_ |
| Fiyatlandırma | On-Demand                                   |

- Ek ödeme kabul edilmez. Üç AZ ve veri servislerinin HA topolojisini koru; gerekirse yayın süresini kısalt. 7/24 yayın veya availability SLA taahhüdü yoktur. Reserved Instances ve Savings Plans kullanma.
- AWS development ortamı ve Organizations oluşturma. Ortak modülleri `account` / `environment` parametreleriyle gelecekteki multi-account yapısına hazır tut. Gelecekte management, development ve production account'ları ayrılır; workload'lar member account'larda, IAM Identity Center, SCP, ayrı OIDC rolleri, VPC, state ve secrets ile izole edilir. Geçişte bütçe yeniden değerlendirilir; `development` ve `main` kendi ortamlarına deploy eder.
- Küçük başlangıç kapasitesi ve managed servisler kullan; EKS, API Gateway, Aurora, RDS Proxy, ayrı queue servisi ve multi-region kapsam dışıdır.
- Kredi uygunluğunu, kalan krediyi ve son kullanma tarihini takip et. AWS Budgets ve Cost Anomaly Detection kesin harcama limiti değildir; yapılandırmaları Foundation aşamasında kurulur. Kredi tükenmeden ücretli kaynakları kontrollü kaldır; snapshot, storage ve diğer kalan giderleri hesaba kat. Altyapı yeniden oluşturulabilir ve gerekli veriler korunabilir olmalı.
- **Maliyet kontrolü:** Stockholm On-Demand ön hesabı iki ECS task ve üç aktif NAT AZ varsayar. RDS cluster compute yaklaşık 0,255 USD/saat, altı Valkey node'u 0,096 USD/saat, ECS 0,08688 USD/saat ve NAT 0,138 USD/saat tutar. Ara toplam yaklaşık 0,576 USD/saat. Valkey ön hesabı, mevcut 0,120 USD/saat Redis OSS tahminine AWS'nin node-based Valkey için yayımladığı %20 fiyat farkını uygular. [RDS bölgesel fiyatı](https://sparecores.com/database/aws/db.c6gd.medium) · [Redis OSS fiyat referansı](https://instances.usage.ai/aws/elasticache/cache.t4g.micro) · [ElastiCache fiyatlandırması](https://aws.amazon.com/elasticache/pricing/) · [Fargate bölgesel fiyatı](https://instances.usage.ai/fargate?region=eu-north-1) · [NAT bölgesel fiyatı](https://natiffy.com/nat-gateway-pricing/) · [AWS NAT fiyatlandırması](https://aws.amazon.com/vpc/pricing/)
- Ara toplam ALB, storage, public IPv4, data processing/transfer, snapshot, ECR, KMS ve diğer giderleri içermez. Bu ara toplamla 100 USD yaklaşık 174 saatlik (7,2 gün) teorik üst sınır sağlar.

#### Eylem Planı

- [x] **1. [AWS]** Stockholm (`eu-north-1`) On-Demand saatlik maliyet ön hesabını, aktif Free Plan kredisini ve erken bütçe alarmını doğrula.
    - **Doğrulama:** 100 USD aktif kredi, _"Free plan account does not get charged"_ koruması ve ücretsiz aylık bütçe alarmı aktif olmalı.
    - **Yapılanlar:** Stockholm (`eu-north-1`) On-Demand ön hesabı 100 USD bütçe dahilinde doğrulandı; yeni AWS Free Plan hesabında 100 USD kredi (son geçerlilik: 15 Aralık 2027) ve harcama koruması teyit edildi; AWS Budgets üzerinde `monthly-spend-guard` alarmı oluşturuldu _(Bölüm 2.3'te Terraform bütçesi kurulduğunda kaldırılacak veya kapsamı ayrılacak)_.
    - **Kalanlar:** Yeni Free Plan konsolunda gizli olan Billing Preferences bildirimleri, yalnızca ileride `Activate advanced features` açılırsa kontrol edilecek.

---

### [x] 1.2. Terraform yapısı ve state

#### Ön Koşul

Bölüm 1.1 tamamlanmış olmalı.

#### Özet

`infrastructure/` dizin yapısı (`root.hcl`, `modules/`, `environments/<env>/{env.local.hcl,bootstrap,foundation,service}/`), S3 remote backend standartları, Terraform/Terragrunt/Provider sürüm pin'leme ve etiketleme kuralları uygulanır.

#### Amaç

Altyapı state'lerini sorumluluk ve yaşam döngüsüne göre ayırmak, state kaybını ve kilit çakışmalarını önlemek ve maliyet takibini standartlaştırmak.

#### Kazanım

Temiz state izolasyonu (`bootstrap → foundation → service`), güvenli S3 remote lock (`use_lockfile=true`) ve cost allocation tag'leri aktif edilmiş tekrar üretilebilir IaC temeli.

#### Teknik Kararlar

| State      | Uygulayan                                  | Sorumluluk                                                                                                                                                                    |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bootstrap  | İlk kurulumda operatör                     | Terraform state bucket'ı, başlangıç IAM ve GitHub OIDC                                                                                                                        |
| Foundation | İlk kurulumda operatör                     | Bütçe ve temel audit, VPC, kalıcı RDS, DB bağlantıları için SSM, ECR, ECS cluster, CloudShell erişimi ve ilk Migration task tanımı için gerekli IAM, ağ ve log yapılandırması |
| Service    | İlk API yayınından itibaren GitHub Actions | Aynı VPC, RDS ve ECS cluster üzerinde API servisi, ElastiCache for Valkey, uygulama S3 bucket'ı, ALB, CloudFront, autoscaling ve uygulama monitoring                          |

- `infrastructure/` altında tek-kaynak Terragrunt yapısı kullan: proje düzeyi ortak ayarlar (`project`, `github_repository`, S3 `remote_state`, `generate "provider"` ve `default_tags`) `infrastructure/root.hcl` içinde, ortam düzeyi ortak değerler (`environment`, `aws_account_id`, `aws_region`) gitignored `infrastructure/environments/<env>/env.local.hcl` (`env.local.hcl.example` takip edilir) içinde, katmana özel yerel değerler ise ilgili katmanda (`local.hcl` + `local.hcl.example`) yalnızca bir kez tanımlanır; paylaşılan Terraform modülleri `infrastructure/modules/` altında, ortam katmanları `infrastructure/environments/<env>/{bootstrap,foundation,service}/terragrunt.hcl` altında tutulur. HCP Terraform ekleme.
- State'leri `bootstrap → foundation → service` sırasıyla uygula; teardown ters sırada ilerler, normal teardown bootstrap'ı kapsamaz. State'ler arasında AWS data source'ları ve gerektiğinde SSM üzerinden hassas olmayan ID/ARN/endpoint paylaşımı kullan.
- S3 remote backend: `root.hcl` tarafından dinamik üretilen ayrı state key'leri (`<layer>/terraform.tfstate`), varsayılan SSE-S3, versioning, Block Public Access, `use_lockfile=true`, `force_destroy=false`; noncurrent version expiration 30 gün. Mevcut state sürümünü süreye bağlı silme. Özel KMS key veya DynamoDB kullanma.
- İlk bootstrap'ı local state ile yap, ardından `init -migrate-state` ile S3 backend'e geçir (mevcut `production` state'i `bootstrap/terraform.tfstate` altında korunur). Lokal IAM Identity Center (veya Free Plan'da `aws login`) ve CI/CD GitHub OIDC ile geçici credentials kullan.
- Terraform (`1.17+`), Terragrunt ve uyumlu AWS Provider sürümlerini pinle, her Terragrunt unit dizininde `.terraform.lock.hcl` commit et. `.terragrunt-cache/`, state, lokal değer dosyaları (`env.local.hcl`, `local.hcl`, `*.tfvars`) ve saved plan dosyalarını commit etme.
- Naming: `<project>-<environment>-<resource>`. Provider `default_tags` ile yalnız `Project=nestjs-skeleton`, `Environment=production` ortak tag'lerini uygula; AWS Billing cost allocation aktivasyonu yap. CD'nin oluşturduğu kaynaklarda aynı tag'leri kullan.

#### Eylem Planı

- [x] **1. [Proje]** `.gitignore` Terraform/Terragrunt kurallarını, `infrastructure/` dizin iskeletini (`root.hcl`, `modules/`, `environments/production/{env.local.hcl,bootstrap,foundation,service}/`) ve `bootstrap` S3 state/IAM/OIDC tanımlarını oluştur.
    - **Doğrulama:** `git status --ignored` state, `.terragrunt-cache/` ve lokal değer dosyalarını (`env.local.hcl`, `local.hcl`, `*.tfvars`) dışlamalı; `terraform fmt -check`, `terragrunt hcl fmt --check` ve `validate` geçmeli; `.terraform.lock.hcl` commit edilmeli.
    - **Yapılanlar:** `.gitignore` kuralları (`.terragrunt-cache/`, `env.local.hcl`, `local.hcl`, `*.tfvars`, `*.tfstate*`) eklendi ve doğrulandı; `infrastructure/` iskeleti kuruldu; ilk kurulumda `infrastructure/bootstrap/` altında S3 remote state bucket (SSE-S3, versioning, Block Public Access, `force_destroy=false`, 30 gün noncurrent expiration, TLS-only policy; özel KMS/DynamoDB yok), sürüm pin'leri (`Terraform >= 1.17`, `AWS ~> 6.75`), `default_tags` (`Project=nestjs-skeleton`, `Environment=production`) ve `.terraform.lock.hcl` (`hashicorp/aws v6.75.0`) oluşturuldu; ardından onaylı mimari karar değişikliğiyle tek-kaynak Terragrunt yapısına (`infrastructure/root.hcl`, `infrastructure/environments/production/env.local.hcl` + `env.local.hcl.example`, `infrastructure/modules/bootstrap/`, `infrastructure/environments/production/bootstrap/terragrunt.hcl` + `local.hcl`) geçirildi.

- [x] **2. [Lokal]** Terraform, AWS CLI ve ARM64 Docker Buildx kurulumunu yap; geçici CLI oturumu açarak bootstrap `apply` ve S3 state migration'ını tamamla.
    - **Doğrulama:** `aws sts get-caller-identity` geçici rol dönmeli; `terraform state list` tüm bootstrap kaynaklarını S3 backend'de göstermeli; lokal `terraform.tfstate*` temizlenmeli.
    - **Yapılanlar:** Terraform `v1.17.3`, Terragrunt `v1.2.4` (Homebrew), AWS CLI `2.40.0` ve `linux/arm64` Docker Buildx doğrulandı; Free Plan kredilerini korumak için IAM Identity Center/Organization açılmadan `aws login` ile `AccountFullAccessRole` geçici oturumu kuruldu; ilk `terraform apply` (18 kaynak) local state ile uygulanıp `backend.tf` üzerinden S3 backend'e (`bootstrap/terraform.tfstate`, `encrypt = true`, `use_lockfile = true`) `init -migrate-state` ile taşındı, `state list` doğrulandı ve lokal `terraform.tfstate*` temizlendi.

- [x] **3. [AWS]** Billing & Cost Management altında `Project` ve `Environment` Cost Allocation Tags aktivasyonunu kontrol et.
    - **Doğrulama:** Etiketler Cost Allocation Tags ekranında aktif olmalı.
    - **Yapılanlar:** Free Plan konsolundaki Cost Allocation Tags görünürlüğü kontrol edildi.
    - **Kalanlar:** Cost Allocation Tags (`Project`, `Environment`) Free Plan arayüzünde görünmüyor; ileride `Activate advanced features` açılırsa Billing & Cost Management → Cost Allocation Tags altından `Activate` edilecek.

---

### [x] 1.3. Erişim ve temel güvenlik

#### Ön Koşul

Bölüm 1.2 tamamlanmış olmalı.

#### Özet

AWS hesap erişim güvenliği (root MFA, kalıcı key yasağı, ayrı IAM rolleri, IAM Access Analyzer), GitHub `production` Environment koruması, Secret Scanning / Push Protection ve workflow SHA sabitlemesi sağlanır.

#### Amaç

En az ayrıcalık (least privilege) ve sıfır güven (zero trust) ilkeleriyle kalıcı kimlik bilgisi riskini ortadan kaldırmak ve tedarik zinciri / repo güvenliğini sağlamak.

#### Kazanım

Geçici OIDC/SSO kimlikleriyle çalışan izole roller, `main` branch'ine kilitli GitHub `production` Environment, sızıntı korumalı repository ve tam SHA ile sabitlenmiş güvenli CI/CD workflow'ları.

#### Teknik Kararlar

- AWS root MFA etkin; root access key, kalıcı AWS access key ve SSH erişimi yok. Least privilege, defense in depth, zero trust, default deny, fail secure, network izolasyonu ve encryption uygula.
- Terraform, image build, deployment, ECS execution/runtime, Migration task'ı, CloudShell veritabanı operatörü ve Grafana integration rollerini ayır. OIDC trust ve `iam:PassRole` kapsamını sınırlandır.
- GitHub `production` Environment oluştur; yalnız `main` deployment yapabilsin. Required reviewers ve wait timer kullanma. Deployment job'ını bu Environment'a bağla; OIDC trust'ı repository ve Environment kimliğiyle sınırlandır.
- Stockholm'de ücretsiz IAM Access Analyzer external access analyzer etkinleştir; ücretli internal/unused analyzer kullanma.
- [Repository Rulesets](1-pre-deployment.md#repository-rulesets) kurallarının `main` ve `development` için etkin olduğunu doğrula. GitHub Secret Scanning ve Push Protection desteği varsa etkinleştir. GitHub Actions referanslarını tam commit SHA ile sabitle; workflow/job izinlerini minimum kapsamda tut.

#### Eylem Planı

- [x] **1. [Proje]** Mevcut `.github/workflows/` dosyalarında SHA pin ve minimum `permissions:` doğrulamasını yap; `bootstrap` modülünde (`infrastructure/modules/bootstrap/`) GitHub OIDC provider ve ayrıştırılmış IAM rollerini tanımla.
    - **Doğrulama:** Tüm harici `uses:` satırları 40 karakterlik commit SHA ile sabitli, minimum `permissions:` tanımlı ve `iam:PassRole` kapsamı kısıtlı olmalı.
    - **Yapılanlar:** 6 mevcut workflow dosyasında tüm harici `uses:` referanslarının 40 karakterlik commit SHA ile sabitlendiği ve minimum `permissions:` (`contents: read`; `publish-docs.yml` için `{}`) tanımlandığı doğrulandı _(yeni deployment workflow'ları da aynı kuralla yazılacak)_. `bootstrap` modülünde (`infrastructure/modules/bootstrap/`, `infrastructure/environments/production/bootstrap/terragrunt.hcl` üzerinden çağrılır) GitHub OIDC provider ve `repo:ersinware/nestjs-skeleton:environment:production` trust policy'sine bağlı 7 ayrıştırılmış IAM rolü ile kısıtlı `iam:PassRole` tanımlandı _(Grafana rolü Bölüm 4 için `iam.tf` içinde yorum satırı şablonu olarak hazır)_.

- [x] **2. [AWS]** Hesapta IAM user, root parolası ve kalıcı access key olmadığını doğrula; `eu-north-1` bölgesinde ücretsiz External Access Analyzer oluşturmayı dene.
    - **Doğrulama:** `Users: 0`, `AccountPasswordPresent: 0`, `AccountAccessKeysPresent: 0` olmalı ve `eu-north-1` External Access Analyzer aktif olmalı.
    - **Yapılanlar:** `aws iam get-account-summary` ile `Users: 0`, `AccountPasswordPresent: 0` ve `AccountAccessKeysPresent: 0` doğrulandı (yeni Free Plan hesabında root erişimi AWS tarafından kapalı/yönetilen modda, operatör erişimi `AccountFullAccessRole` geçici oturumu ile sağlanıyor).
    - **Kalanlar:** `eu-north-1` bölgesinde ücretsiz External Access Analyzer oluşturma işlemi Free Plan SCP'si tarafından engellendi (`AccessDeniedException`); ileride `Activate advanced features` açılırsa `aws accessanalyzer create-analyzer` ile etkinleştirilecek.

- [x] **3. [GitHub]** `production` Environment (`main` branch kuralı, reviewer/wait timer kapalı), Secret Scanning / Push Protection ve `main`/`development` Repository Rulesets ayarlarını yapılandır ve doğrula.
    - **Doğrulama:** `gh api` çıktılarında `production` Environment branch policy'si, `secret_scanning: enabled`, `secret_scanning_push_protection: enabled` ve aktif ruleset'ler doğrulanmalı.
    - **Yapılanlar:** `production` Environment oluşturuldu ve yalnızca `main` branch'ine sınırlandı (reviewer ve wait timer kapalı); Advanced Security altında Secret Scanning ve Push Protection etkinleştirildi (`gh api` ile doğrulandı); `main` ve `development` Repository Rulesets kurallarının aktif olduğu doğrulandı.

---

## [x] 2. AWS altyapısı

### [x] 2.1. Network

#### Ön Koşul

Bölüm 1 tamamlanmış olmalı.

#### Özet

Üç AZ'li VPC, internal ALB, private ECS subnet'leri, izole data subnet grubu, Regional NAT Gateway, S3 Gateway Endpoint ve sıkı security group zinciri `foundation` state'inde kurulur.

#### Amaç

Uygulama ve veri katmanlarını genel internetten izole etmek, origin bypass'ı engellemek ve ücretli interface endpoint'lere gerek kalmadan S3/outbound erişimi sağlamak.

#### Kazanım

Üç AZ'de yüksek erişilebilirlikli, public IP'siz private çalışma ağı ve yalnızca izinli portlar arası geçişe izin veren savunmalı ağ topolojisi.

#### Teknik Kararlar

- VPC üç AZ'yi desteklemeli. Internal ALB, private ECS subnet'leri ve PostgreSQL/Valkey için ortak isolated data subnet grubu kullan. ECS public IP kullanma; data subnet'lerine internet route verme.
- Outbound erişim için Regional NAT Gateway, S3 erişimi için S3 Gateway Endpoint kullan. CloudFront VPC Origin için gerekli ağ ön koşullarını sağla. Security group zincirinde yalnız gerekli portlara izin ver; PostgreSQL ve Valkey ayrı security group'larla izole edilir. Origin bypass'ı engelle; gereksiz NACL veya ücretli interface endpoint ekleme.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/modules/network/` ve `infrastructure/environments/production/foundation/terragrunt.hcl` içinde üç AZ'li VPC, subnet katmanları (ALB / ECS private / isolated data), Regional NAT Gateway, S3 Gateway Endpoint ve katmanlı security group kurallarını Terraform/Terragrunt ile tanımla. `infrastructure/modules/` altında (bu ve sonraki bölümlerde) oluşturulacak tüm paylaşılan modülleri `account` ve `environment` değişkenlerini kabul edecek şekilde parametrik tasarla.
    - **Doğrulama:** Paylaşılan modül değişkenlerinde `account` ve `environment` parametrelerinin tanımlı ve `production` değerine sabitlenmemiş (hardcoded olmayan) olduğunu doğrula. `terragrunt --working-dir infrastructure/environments/production/foundation validate` ve `plan` çıktılarında ECS subnet'lerinde public IP ataması olmadığını, data subnet route table'larında internet/NAT route bulunmadığını ve VPC interface endpoint eklenmediğini doğrula.
    - **Yapılanlar:** `infrastructure/modules/network/` (`versions.tf`, `variables.tf`, `locals.tf`, `vpc.tf`, `subnets.tf`, `routing.tf`, `endpoints.tf`, `security-groups.tf`, `outputs.tf`) paylaşılan modülü `account`, `environment` ve `project` parametreleriyle sabit `production` veya hesap ID'si içermeden oluşturuldu; 3 AZ'li VPC (`10.0.0.0/16`, DNS support/hostnames açık), 9 private subnet (`alb`/`ecs`/`data`, tümü `map_public_ip_on_launch = false`), 3 katman route table, Regional NAT Gateway (`availability_mode = "regional"`), yalnızca `ecs` route table'ına bağlı ücretsiz S3 Gateway Endpoint, 6 Security Group ve 19 standalone SG kuralı (`alb` 0 ingress; `rds`/`valkey` 0 egress; `ecs_api`/`ecs_migration`/`cloudshell_operator` için VPC DNS Resolver `10.0.0.2/32` TCP/UDP `53` ve HTTPS `443` egress) tanımlandı. `infrastructure/environments/production/foundation/terragrunt.hcl` ve `.terraform.lock.hcl` (`hashicorp/aws v6.75.0`) üretildi; `terraform fmt -check`, `terragrunt hcl fmt --check`, `validate` ve `plan` (`51 to add, 0 to change, 0 to destroy`; interface endpoint ve özel NACL yok) doğrulandı.
- [x] **2. [AWS]** `foundation apply` sonrasında oluşturulan VPC, subnet, NAT Gateway, S3 Gateway Endpoint ve security group kurallarını incele.
    - **Doğrulama:** Üç farklı AZ'de subnet'lerin oluştuğunu, S3 Gateway Endpoint'in ilgili route table'lara bağlı olduğunu ve data security group'larının yalnızca izinli kaynak security group'lardan trafik kabul ettiğini doğrula.
    - **Yapılanlar:** `terragrunt --working-dir infrastructure/environments/production/foundation apply` Free Plan SCP engeli olmadan tamamlandı (`51 added`) ve tüm 51 kaynak S3 remote state (`foundation/terraform.tfstate`) altında doğrulandı. Salt-okunur AWS CLI kontrolleriyle (`eu-north-1`) VPC DNS ayarları, 3 AZ'ye dağılmış 9 subnet (`MapPublicIpOnLaunch=false`), `ecs` route table'ındaki Regional NAT Gateway (`available`) ve S3 Gateway Endpoint (`available`) rotaları, `alb`/`data` tablolarının yalnızca local rota içermesi ve 6 SG'deki 19 kuralın matrise birebir uyumu teyit edildi. Mola süresince maliyet kontrolü için `destroy` (`51 destroyed`) ile temiz kaldırma da doğrulanıp ardından çalışma devam ettiği için `foundation apply` ile ağ yeniden ayağa kaldırıldı (canlı).

---

### [x] 2.2. Secret management ve IAM

#### Ön Koşul

Bölüm 2.1 ile birlikte `foundation` kapsamında hazırlanır.

#### Özet

SSM Standard Parameter Store (`aws/ssm` KMS key) üzerinde yapılandırma ve gizli parametreler yönetilir; `ephemeral.aws_ssm_parameter` ve `master_password_wo` ile secret'ların state'e yazılması engellenir ve rol bazlı SSM erişimi sınırlandırılır.

#### Amaç

Veritabanı parolalarını ve harici servis token'larını Terraform state, Git, Docker image veya log'lara sızdırmadan güvenli şekilde runtime container'lara enjekte etmek.

#### Kazanım

State/log hijyeni tam korunmuş, servis bazlı ayrıştırılmış DB kimlik bilgileri (`app_migration`, `app_runtime`, `app_replica`) ve en az ayrıcalıklı SSM enjeksiyonu.

#### Teknik Kararlar

- SSM Standard Parameter Store kullan: hassas olmayan değerler `String`, hassas değerler `SecureString`; AWS-managed `aws/ssm` KMS key. Secrets Manager ve özel KMS key oluşturma. IAM erişimini gerekli parameter ARN'leriyle sınırlandır; AWS-managed key ayrı key policy izolasyonu sağlamaz.
- İlk `foundation` apply, RDS oluşturulmadan önce eksik yönetici parolasını üretip SSM’e kaydeden hazırlığı çağırır. RDS hazır olduğunda uygulama rolleri için eksik bağlantı URL'lerini SSM `SecureString` olarak oluştur. Migration ve runtime için ayrı writer URL'leri, replica için reader URL'si kullan. Her rol için servis kısıtlarına uyan kriptografik güvenli rastgele 32 karakterlik parola üret. Mevcut secret'ları koru. Operatör URL'lerdeki parolaları RDS üzerinde rollerine atar. Harici servis credential'larını bir defaya mahsus güvenli şekilde SSM'e ekle.
- Secret değerleri Git, image, log, state veya saved plan'a yazılmaz. `ephemeral.aws_ssm_parameter` ve RDS `master_password_wo` kullan. Rotation yapılmadığı sürece write-only version değerleri sabit kalır. IaC yalnız gerekli referansları yönetir. Credential rotation ve rotation workflow'u kapsam dışıdır.
- ECS execution role ilgili SSM bağlantı URL'sini container'a aktarır. Migration task'ına yalnız `app_migration`, API'ye `app_runtime` ve varsa `app_replica` URL'sini ver. Yönetici parolasına erişimi altyapı kurulumu ve yetkili veritabanı operatörüyle sınırlandır.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/foundation/` içinde RDS yönetici parolasını ve eksik rol bağlantı URL'lerini (32 karakterlik kriptografik rastgele parolalarla) SSM `SecureString` olarak mevcut secret'ları ezmeden üreten hazırlık mekanizmasını, `ephemeral.aws_ssm_parameter` ve `master_password_wo` referanslarıyla tanımla.
    - **Yapılanlar:** `infrastructure/script/provision-ssm-secrets.mjs` (`--mode pre-rds|post-rds`, `--no-overwrite`, `Standard` tier, `SecureString` / `alias/aws/ssm`, secret değerlerini stdout/stderr'e yazmadan, sıfır dış bağımlılıklı Node.js CLI + `provision-ssm-secrets.spec.ts` Vitest birim testleri) idempotent hazırlık script'i oluşturuldu; `pre-rds` modu 32 karakterlik RDS-uyumlu `db/master-password` ve 7 `app/{hashing-key,jwt-*}` (32 byte hex) parametresini, `post-rds` modu ise 32 karakterlik RFC 3986 unreserved parolalı `db/{migration,runtime,replica}-url` parametrelerini üretecek şekilde hazırlandı. `infrastructure/modules/foundation/` kompozisyon kök modülü (`./network` + `./secrets-iam`) oluşturuldu (`network` modülü `infrastructure/modules/foundation/network/` altına taşındı) ve `infrastructure/environments/production/foundation/terragrunt.hcl` içine `before_hook "provision_pre_rds_secrets"` (`plan`/`apply` öncesi) eklendi. Canlı `apply` ile `54` yönetilen kaynak (`51 module.network.*` + `3 module.secrets_iam.*`) ve `6` `data` kaynağı kuruldu; `before_hook` idempotency'si (`[SKIP] ... (already exists)`) canlıda doğrulandı. Bölüm `2.4. PostgreSQL` kapsamında ertelenen `ephemeral.aws_ssm_parameter` → `master_password_wo` bağlantısı ve `after_hook "provision_post_rds_secrets"` (`db/{migration,runtime,replica}-url` üretimi) de tamamlanıp canlıda doğrulandı (`15` SSM parametresi, canlı state JSON'da `0` secret sızıntısı).
- [x] **2. [Proje]** ECS execution role IAM policy'lerini her task/container'ın yalnızca kendi yetkili olduğu SSM parameter ARN'lerini okuyabileceği şekilde kısıtla (`app_migration` → Migration task; `app_runtime` + `app_replica` → API; Grafana token'ları → yalnız ilgili sidecar).
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/foundation show -json` çıktısında düz metin parola veya connection URL bulunmadığını doğrula. IAM policy'lerde `ssm:GetParameters` / `ssm:GetParameter` yetkilerinin `*` yerine spesifik parameter ARN'lerine bağlı olduğunu doğrula.
    - **Yapılanlar:** `infrastructure/modules/bootstrap/iam.tf` içine task bazlı SSM izolasyonu için ayrı `ecs_migration_execution` rolü (`nestjs-skeleton-production-ecs-migration-execution-role`, `aws:SourceAccount` koşullu, `AmazonECSTaskExecutionRolePolicy`) eklendi, `iam:PassRole` hedef listesi 4 ECS rolünü kapsayacak şekilde güncellendi ve `bootstrap apply` ile canlıya alındı (`20` yönetilen kaynak). `infrastructure/modules/foundation/secrets-iam/` modülünde 3 rol için wildcard'sız (`*` yok) spesifik ARN'li inline `aws_iam_role_policy` kaynakları tanımlandı ve canlıda `aws iam get-role-policy` ile doğrulandı: `ecs-execution` (16 ARN; `db/master-password` ve `db/migration-url` yok), `ecs-migration-execution` (4 ARN: `db/migration-url` ve `observability/loki-{token,host,instance-id}`), `cloudshell-operator` (4 DB ARN'i; `app/*` ve `observability/*` yok). `terragrunt --working-dir infrastructure/environments/production/foundation show -json` canlı state JSON denetiminde `0` yasak kaynak (`aws_ssm_parameter`/`random_password`/`random_string`/`aws_secretsmanager_secret_version`) ve `0` düz metin secret sızıntısı doğrulandı.
- [x] **3. [AWS]** Harici servis credential'larını (Grafana Cloud token'ları, SMTP/email, Sentry vb.) bir defaya mahsus güvenli şekilde AWS Systems Manager Parameter Store'a `SecureString` olarak ekle.
    - **Doğrulama:** `aws ssm describe-parameters --region eu-north-1` ile beklenen tüm `SecureString` parametrelerin `aws/ssm` key'i ile oluşturulduğunu (değerleri yazdırmadan) doğrula.
    - **Yapılanlar:** Lokal `.env` dosyalarından (`local/.env`, `local/otel-collector/.env`) değerler log'a/terminale yazdırılmadan okunarak 4 hazır harici servis parametresi `--no-overwrite`, `Standard` tier ve `Project`/`Environment` tag'leriyle SSM Parameter Store'a (`eu-north-1`) eklendi: `app/email-api-key` (`SecureString`), `app/sentry-dsn` (`SecureString`), `observability/otlp-headers` (`SecureString`) ve `observability/otlp-endpoint` (`String`). `aws ssm describe-parameters` ile 12 canlı parametrenin tamamının (`11 SecureString` [`KeyId=alias/aws/ssm`, `Tier=Standard`] + `1 String` [`Tier=Standard`]) doğru metadata ile kayıtlı olduğu doğrulandı.
    - **Kalanlar:** Fluent Bit için gereken `observability/loki-host` (`String`), `observability/loki-instance-id` (`String`) ve `observability/loki-token` (`SecureString`) parametreleri lokal `.env` dosyalarında bulunmadığından bu adımda atlandı; Bölüm `4.2` adım `5`'te Grafana Cloud üretim token'larıyla birlikte SSM Parameter Store'a eklenecek ve `observability/otlp-headers` üretim Collector token'ı ile güncellenecek.

---

### [x] 2.3. ECR, audit ve kaynak korumaları

#### Ön Koşul

Bölüm 1.2 tamamlanmış olmalı.

#### Özet

Immutable tag ve Basic scan-on-push özellikli ECR deposu, temel CloudTrail audit'i, AWS Budgets / Cost Anomaly Detection ve saved plan JSON üzerinden yıkıcı değişiklik engelleme mekanizması kurulur.

#### Amaç

Production container image'larının değiştirilemezliğini garanti altına almak, bütçe aşımını erken fark etmek ve veritabanı/storage gibi kalıcı kaynakların yanlışlıkla silinmesini önlemek.

#### Kazanım

Güvenli image deposu, harcama/audit görünürlüğü ve `terragrunt show -json` tabanlı otomatik yıkıcı değişiklik koruması.

#### Teknik Kararlar

- Production ECR deposunda immutable tag ve Basic Scanning scan-on-push etkinleştir; Enhanced Scanning/Inspector kullanma. CloudTrail temel audit'i, bütçe ve anomaly kontrollerini kur.
- Normal in-place update ve stateless replacement otomatik uygulanabilir. PostgreSQL cluster, üç Valkey replication group ve kalıcı veri içeren S3 bucket gibi korunan kaynakların otomatik delete/replacement işlemlerini engelle.
- Saved plan JSON (`terragrunt show -json`) içindeki `resource_changes[].change.actions` alanında `delete` içeren işlemleri (her iki replacement sırası dahil) tespit et; normal apply öncesinde dur. [Terraform JSON plan formatı](https://developer.hashicorp.com/terraform/internals/json-format).
- Genel `prevent_destroy` politikası veya genel amaçlı otomatik database replacement/restore mekanizması oluşturma. Ayrı manuel teardown akışında gerekli yedekleri doğrula, korumaları kontrollü kaldır; gerçek replacement gerektiğinde restore ve veri doğrulaması tamamlanmadan eski kaynağı silme.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/foundation/` içinde immutable tag ve Basic scan-on-push ayarlı ECR repository, CloudTrail temel audit, AWS Budgets ve Cost Anomaly Detection kaynaklarını tanımla.
    - **Yapılanlar:** `infrastructure/modules/foundation/ecr-audit/` (`versions.tf`, `variables.tf`, `locals.tf`, `ecr.tf`, `cloudtrail.tf`, `budgets.tf`, `outputs.tf`) paylaşılan modülü oluşturuldu ve `infrastructure/modules/foundation/` kompozisyon modülüne bağlandı: immutable tag (`IMMUTABLE`), Basic scan-on-push (`scan_on_push = true`), `AES256` ve `force_delete = false` ayarlı ECR deposu (`nestjs-skeleton-production-release`); ücretsiz ilk multi-region management-only CloudTrail (`include_global_service_events = true`, `enable_log_file_validation = true`) + Block Public Access (4/4) / `BucketOwnerEnforced` / `AES256` / TLS-only / `aws:SourceArn` + `aws:SourceAccount` bucket policy / 90 gün retention'lı CloudTrail S3 bucket'ı; `100 USD` aylık AWS Budget (`50%`/`80%`/`100%` `ACTUAL` + `80%` `FORECASTED`) ve `DIMENSIONAL`/`SERVICE` Cost Anomaly Detection monitor + `DAILY` (`>= 10 USD`) e-posta aboneliği _(AWS API gereği `EMAIL` abonelikleri `DAILY`/`WEEKLY` destekler; `IMMEDIATE` yalnızca SNS ile kullanılır)_. Operatör e-posta adresi için takip edilen `infrastructure/environments/production/foundation/local.hcl.example` şablonu ve gitignored `local.hcl` yapısı eklendi.
    - **Kalanlar:** ECR repository lifecycle policy'si (untagged 7 gün + aktif ve önceki 3 başarılı release koruma) planlandığı gibi Bölüm `3.1`'de eklenecek.
- [x] **2. [Proje]** Deployment workflow / script katmanında saved plan JSON (`terragrunt show -json`) üzerinde `resource_changes[].change.actions` içinde korunan kaynaklar (PostgreSQL cluster, 3 Valkey replication group, kalıcı S3 bucket) için `delete` içeren işlemleri yakalayıp apply öncesi durduran kontrolü ekle.
    - **Doğrulama:** ECR Terraform tanımında `image_tag_mutability = "IMMUTABLE"` ve `scan_on_push = true` olduğunu doğrula. `delete` içeren sentetik bir plan JSON'u üzerinde koruma kontrolünün başarısız çıkıp apply'ı durdurduğunu doğrula.
    - **Yapılanlar:** Sıfır dış bağımlılıklı Node.js script'i `infrastructure/script/check-plan-guards.mjs` (`chmod +x`) ve Vitest birim testi `infrastructure/script/check-plan-guards.spec.ts` oluşturuldu (`eslint.config.mjs`, `eslint.config.spec.ts`, `vitest.config.mts`, `tsconfig.json`, `tsconfig.build.json` entegrasyonlarıyla). Korunan kaynak tiplerinde (`aws_rds_cluster`, `aws_rds_cluster_instance`, `aws_elasticache_replication_group`, `aws_s3_bucket`) `"delete"` içeren tüm aksiyonları (`["delete"]`, `["delete", "create"]`, `["create", "delete"]`) `exit 1` ile engeller, bozuk/eksik JSON'da fail-closed (`exit 2`) döner ve `before`/`after` değerlerini yazdırmaz. 19 Vitest birim testi ve gerçek saved plan JSON üzerinde canlı guard denetimi (`exit 0`, 66 resource change) geçti.
    - **Kalanlar:** GitHub Actions deployment workflow'larından `check-plan-guards.mjs` çağrısının bağlanması Bölüm `5`'te yapılacak.
- [x] **3. [AWS]** `foundation apply` sonrasında ECR deposunun, CloudTrail kaydının, AWS Budget uyarı eşiklerinin ve Cost Anomaly Detection aboneliğinin aktif olduğunu kontrol et.
    - **Yapılanlar:** `foundation apply` hatasız tamamlandı (Free Plan SCP engeli oluşmadı); `terragrunt state list` çıktısında mevcut 54 yönetilen kaynağa ek 11 `module.ecr_audit.*` yönetilen kaynağı (toplam `65` yönetilen kaynak + `7` `data` kaynağı) doğrulandı. Salt-okunur AWS CLI kontrolleriyle ECR (`IMMUTABLE`, `scanOnPush: true`, `AES256`), CloudTrail (`IsLogging: true`, `LatestDeliveryError: null`), AWS Budgets (`nestjs-skeleton-production-monthly-budget`, `100.0 USD`, 4 eşik `NotificationState: OK`, `EMAIL` abonesi bağlı) ve Cost Anomaly Detection (`nestjs-skeleton-production-service-anomaly-monitor` `DIMENSIONAL`/`SERVICE` + `nestjs-skeleton-production-service-anomaly-alerts` `DAILY` `>= 10 USD`, `EMAIL` `Status: CONFIRMED`) doğrulandı _(not: Cost Anomaly Detection konsol arayüzü Free Plan hesabında kısıt mesajı gösterse de `ce:*` API üzerinde monitor ve `CONFIRMED` abonelik aktif olarak kayıtlıdır)_.
- [x] **4. [AWS]** Önceden manuel oluşturulmuş geçici bütçe alarmları varsa, çift bildirimi önlemek için bunları kaldır veya kapsamlarını (hesap geneli vs. proje etiketi) açıkça ayır.
    - **Doğrulama:** `aws ecr describe-repositories --region eu-north-1` çıktısında immutable tag ve Basic scanning ayarlarını doğrula. AWS Budgets ve Cost Anomaly Detection bildirim e-posta adresinin onaylı olduğunu doğrula.
    - **Yapılanlar:** Bölüm `1.1`'de manuel oluşturulmuş geçici `My Monthly Cost Budget` (`1.0 USD`) bütçesi `aws budgets delete-budget --region us-east-1` ile silindi; yeniden çalıştırılan `aws budgets describe-budgets` çıktısında hesapta yalnızca Terraform yönetimli `nestjs-skeleton-production-monthly-budget` (`100.0 USD`) bütçesinin kaldığı, Budget `EMAIL` abonesinin bağlı olduğu ve Cost Anomaly Detection `EMAIL` aboneliğinin `CONFIRMED` durumda olduğu doğrulandı.

---

### [x] 2.4. PostgreSQL

#### Ön Koşul

Bölüm 2.1 ve 2.2 `foundation` içinde birlikte uygulanır.

#### Özet

`eu-north-1` bölgesinde PostgreSQL 18.7, `db.c6gd.medium` (3 instance'lı Multi-AZ DB Cluster), `gp3` storage, deletion protection, TLS kapalı (`rds.force_ssl=0`) private ağ erişimi ve üç ayrı DB rolü yapılandırılır.

#### Amaç

Yüksek erişilebilirlikli, read/write ve role göre ayrıştırılmış, uygulama bağlantı sözleşmesine tam uyumlu kalıcı PostgreSQL katmanını kurmak.

#### Kazanım

Otomatik failover'lı 1 writer + 2 reader PostgreSQL 18.7 kümesi, izole `app_migration` / `app_runtime` / `app_replica` rolleri ve private ağ içi güvenli erişim.

#### Teknik Kararlar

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

- RDS for PostgreSQL Multi-AZ DB Cluster: üç farklı AZ'de bir writer ve iki okunabilir reader, automatic failover. Ayrı read replica oluşturma. Semisynchronous replication kullan; reader lag kabul edilir.
- `DATABASE_URL`: API için `app_runtime`, Migration task'ı için `app_migration` ile writer endpoint. API bu bağlantıyı yazma, transaction, tutarlılık veya güvenlik gerektiren okumalar, cacheable queries ve pg-boss için kullanır.
- `DATABASE_REPLICA_URL`: API için `app_replica` ile ortak reader endpoint; yalnız lag toleranslı presentation reads. Sorguları instance endpoint'lerine yönlendirme. Failover sonrası aynı endpoint'lerle kopan bağlantıları yeniden kur.
- Encryption at rest, backup/PITR ve deletion protection etkin olsun. Ayrı `app_migration`, `app_runtime`, `app_replica` rolleri kullan ve parola doğrulamasını zorunlu kıl. Runtime'a DDL/master yetkisi verme.
- İlk deployment'ta ECS → RDS bağlantıları private ağ içinde TLS olmadan kurulur. DB cluster parameter group'ta `rds.force_ssl=0` ayarla. PostgreSQL portuna yalnız API, Migration task'ı ve operatör CloudShell VPC security group'larından erişim ver. [AWS RDS PostgreSQL bağlantı ayarları](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)
- 6 Aralık 2026 tarihli kullanıcı tarafından çalıştırılan `describe-orderable-db-instance-options` çıktısı, `eu-north-1` bölgesinde PostgreSQL 18.7 + `db.c6gd.medium` + `gp3` + `SupportsClusters=true` uyumluluğunu ve 20 GiB / 3.000 IOPS ayrı alt sınırlarını doğruladı. Engine desteğini deployment öncesinde yeniden kontrol et.
- [gp3 storage rehberi](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html) ve [CreateDBCluster API](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_CreateDBCluster.html) IOPS/storage oranı konusunda farklı genel sınırlar belirtiyor. 20 GiB / 3.000 IOPS kombinasyonunu oluşturma sırasında doğrula; cluster API 50 IOPS/GiB üst sınırını uygularsa minimum 60 GiB gerekir. Değişiklik gerekirse onay al; ayrı alt sınırları birlikte geçerlilik garantisi sayma.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/foundation/` içinde RDS Multi-AZ DB Cluster (`postgres` 18.7, `db.c6gd.medium`, `gp3`, 20 GiB / 3.000 IOPS), `rds.force_ssl=0` içeren DB cluster parameter group, encryption at rest, deletion protection ve security group kurallarını tanımla.
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/foundation validate` ve `plan` çıktısında `deletion_protection = true`, `storage_encrypted = true` ve `rds.force_ssl = 0` ayarlarının bulunduğunu doğrula.
    - **Yapılanlar:** `infrastructure/modules/foundation/rds/` paylaşılan modülü (`versions.tf`, `variables.tf`, `locals.tf`, `main.tf`, `outputs.tf`) oluşturuldu ve `infrastructure/modules/foundation/` kompozisyon modülüne bağlandı: `ephemeral.aws_ssm_parameter.db_master_password` → `master_password_wo` (`master_password_wo_version = 1`), `aws_db_subnet_group.main` (`module.network.data_subnet_ids`), `aws_rds_cluster_parameter_group.main` (`family = "postgres18"`, `rds.force_ssl = "0"`, `apply_method = "pending-reboot"`) ve `aws_rds_cluster.main` (`engine = "postgres"`, `engine_version = "18.7"`, `db.c6gd.medium`, `gp3`, `allocated_storage = 20`, `storage_encrypted = true`, `deletion_protection = true`, `2.6` hizalı `backup_retention_period = 7`, `preferred_backup_window = "01:00-01:30"`, `preferred_maintenance_window = "sun:03:00-sun:04:00"`, `skip_final_snapshot = false`, `copy_tags_to_snapshot = true`, `lifecycle { ignore_changes = [iops] }`). `infrastructure/environments/production/foundation/terragrunt.hcl` içine production RDS girdileri ve `apply` sonrası `provision-ssm-secrets.mjs --mode post-rds` çağrısını yapan `after_hook "provision_post_rds_secrets"` eklendi. `terraform fmt -check`, `terragrunt hcl fmt --check`, `foundation validate`, saved plan ve `check-plan-guards.mjs` (`exit 0`, `0` yasak secret kaynağı, `0` düz metin parola) geçti.
- [x] **2. [AWS]** Deployment hemen öncesinde `aws rds describe-orderable-db-instance-options --engine postgres --engine-version 18.7 --db-instance-class db.c6gd.medium --region eu-north-1` ile bölgesel engine desteğini yeniden kontrol et.
    - **Yapılanlar:** `aws rds describe-orderable-db-instance-options --engine postgres --engine-version 18.7 --db-instance-class db.c6gd.medium --region eu-north-1` (`exit 0`) ile `gp3` kaydı yeniden doğrulandı: `SupportsClusters: true`, `MultiAZCapable: true`, `SupportsStorageEncryption: true`, `AvailabilityZones: [eu-north-1a, eu-north-1b, eu-north-1c]`, `MinStorageSize: 20`, `MinIopsPerDbInstance: 3000`.
- [x] **3. [AWS]** `foundation apply` sırasında 20 GiB / 3.000 IOPS kombinasyonunun `CreateDBCluster` API tarafından kabul edilip edilmediğini izle (50 IOPS/GiB sınırı uygulanırsa 60 GiB için onay al).
    - **Doğrulama:** RDS konsolu veya `aws rds describe-db-clusters` ile cluster'ın `available` durumda, 3 instance'lı Multi-AZ cluster olarak oluştuğunu ve writer/reader endpoint'lerinin üretildiğini doğrula.
    - **Yapılanlar:** İlk `apply` denemesinde AWS Free Plan'ın `backup_retention_period = 7` ve `engine = "postgres"` Multi-AZ DB Cluster kısıtları (`FreeTierRestrictionError`) nedeniyle hesap kullanıcı tarafından **Paid Plan**'a yükseltildi (kalan Free Tier kredileri devretti) ve kullanıcı talebiyle `monthly_budget_limit_usd` `100` → `20 USD` olarak güncellendi. Paid Plan'da `CreateDBCluster`, `gp3 < 400 GiB` için açık `iops` gönderimini reddetti (`InvalidParameterCombination`) ancak `iops` kaldırılınca `AllocatedStorage = 20 GiB` ile taban **`Iops = 3000` ve `StorageThroughput = 125 MiB/s`** değerlerini otomatik atadı (`60 GiB` artışı gerekmedi). `foundation apply` (`21m48s`, `exit 0`) tamamlandı ve `after_hook "provision_post_rds_secrets"` `db/{migration,runtime,replica}-url` parametrelerini `[CREATED]` olarak oluşturdu. Salt-okunur AWS CLI kontrolleriyle `nestjs-skeleton-production-postgres` cluster'ının `Status = available`, `MultiAZ = true`, `postgres 18.7`, `db.c6gd.medium`, `gp3` (`20 GiB` / `3000 IOPS` / `125 MiB/s`), `StorageEncrypted = true`, `DeletionProtection = true`, `PubliclyAccessible = false`, `BackupRetentionPeriod = 7`, `PreferredBackupWindow = 01:00-01:30`, `PreferredMaintenanceWindow = sun:03:00-sun:04:00`, `rds.force_ssl = 0` (`in-sync`), writer/reader endpoint'leri ve 3 AZ'ye dağılmış 3 `available` member instance'ı (`eu-north-1a/b/c`) doğrulandı. `aws ssm describe-parameters` toplam `15` parametre, `foundation state list` `68` yönetilen + `7` `data` kaynağı, canlı state JSON denetimi `0` yasak secret kaynağı / `0` düz metin sızıntı ve sonraki `foundation plan` `No changes` döndü.
    - **Kalanlar:** CloudShell VPC `psql` üzerinden DB rol/grant kurulumu (`01-before-migration.sql`, `\password`, migration task, `02-after-migration.sql`) Bölüm `5.1`'de; writer/reader `max_connections` doğrulaması Bölüm `3.3` adım `3`'te yapılacak.

---

### [x] 2.5. Valkey

#### Ön Koşul

Bölüm 2.1 (`foundation` VPC/subnet'leri) tamamlanmış olmalı.

#### Özet

İlk API yayınında `service` state'i ile `eu-north-1` bölgesinde cache, session ve rate limiting için üç bağımsız Multi-AZ ElastiCache for Valkey `9.1` replication group (`cache.t4g.micro`, toplam 6 node) kurulur.

#### Amaç

Cache'in graceful degradation, session ve rate limiting'in ise fail-closed davranışlarını birbirinden bağımsız bellek ve eviction politikalarıyla izole etmek.

#### Kazanım

Eviction (`allkeys-lru` vs. `noeviction`) ve failover izolasyonu sağlanmış, otomatik failover özellikli üç ayrı bellek içi veri deposu.

#### Teknik Kararlar

- İlk API yayınında `service` state'i ile Stockholm (`eu-north-1`) bölgesinde node-based ElastiCache for Valkey kur. Engine `valkey`, engine sürümü `9.1`, custom parameter group ailesi `valkey9` olarak hedeflenir. Deployment öncesinde engine ve node type kombinasyonunu bölgede doğrula. [Pre-Deployment Plan, bölüm 12](1-pre-deployment.md) · [AWS parameter group aileleri](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/ParameterGroups.Engine.html)
- Cache, session ve rate limiting için üç bağımsız replication group; her grupta bir primary ve farklı AZ'de replica (`cache.t4g.micro`, toplam altı node; node başına 2 burstable vCPU ve 512 MiB RAM). Multi-AZ ve Automatic Failover etkin; cluster mode disabled, DB 0. Yalnız primary endpoint üzerinden okuma/yazma; reader endpoint kullanılmaz.
- Encryption at rest ve ayrı key namespace'leri kullan. İlk deployment'ta ECS → ElastiCache bağlantıları private ağ içinde TLS ve Valkey kimlik doğrulaması olmadan kurulur. ElastiCache security group'unda Valkey portuna yalnız uygulama ECS security group'undan erişim ver. AWS'de `AUTH` ve RBAC, aktarım şifrelemesi gerektirir. [ElastiCache AUTH](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/auth.html) · [ElastiCache RBAC](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Clusters.RBAC.html)
- Standart asenkron replication kullan ve etkin durability modunun `disabled` olduğunu doğrula. Failover sırasında kısa kesinti ve onaylanmış yazı kaybı mümkündür. Cache kesintisinde graceful degradation, session/rate-limit kesintisinde fail-closed davranışını koru. Recovery tasarımında revocation ve rate-limit tutarlılığını koru. [ElastiCache durability ayarları](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Durability.Configuring.html)
- Gelecekteki AWS development topolojisi: tek instance, üç mantıksal store, ortak `noeviction`; şimdi oluşturma.
- Custom Parameter Group üzerinden `reserved-memory-percent=50`; efektif `maxmemory` yaklaşık 256 MiB/node (gerçek engine değerini doğrula), `maxmemory-samples` AWS varsayılanı (3). `maxmemory` doğrudan ayarlanabilir varsayma.
- Cache: `allkeys-lru`; session ve rate limiting: `noeviction`. Bellek doluluğu, rejected commands, eviction ve CPU credit metriklerini izle.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/service/` içinde üç bağımsız ElastiCache for Valkey `9.1` replication group (`cache.t4g.micro`, Multi-AZ, Automatic Failover, cluster mode disabled, encryption at rest, TLS/AUTH kapalı), `valkey9` custom parameter group'ları (`reserved-memory-percent=50`; cache için `allkeys-lru`, session ve rate limit için `noeviction`) ve security group kurallarını tanımla.
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/service validate` çıktısında üç grubun ayrı parameter group ve primary endpoint referanslarına sahip olduğunu doğrula.
    - **Yapılanlar:** `infrastructure/modules/service/valkey/` paylaşılan modülü (`versions.tf`, `variables.tf`, `locals.tf`, `main.tf`, `outputs.tf`), `infrastructure/modules/service/` kompozisyon kök modülü (`data.tf` yalnızca AWS data source'ları ile `foundation` VPC, 3 isolated `data` subnet ve `valkey-sg` kaynaklarını okur; `terraform_remote_state` kullanılmaz) ve `infrastructure/environments/production/service/terragrunt.hcl` + `.terraform.lock.hcl` (`hashicorp/aws v6.75.0`) oluşturuldu, `.gitkeep` kaldırıldı. 40 karakterlik ElastiCache ID sınırına uyumlu `nestjs-skeleton-production-{cache,session,rate-limit}` (32/34/37 krk) replication group'ları, 3 ayrı `valkey9` parameter group (`reserved-memory-percent = "50"`; `cache: allkeys-lru`, `session`/`rate_limit: noeviction`) ve ortak subnet group tanımlandı. Ayrıca ilk kurulumda hesap düzeyinde tekil `AWSServiceRoleForElastiCache` rolünün tamamen IaC ile yönetilmesi için `infrastructure/modules/bootstrap/iam.tf` içine `aws_iam_service_linked_role.elasticache` eklendi, state'e import edildi ve `bootstrap plan` `No changes` ile doğrulandı. `terraform fmt -check`, `terragrunt hcl fmt --check`, `service validate`, saved plan (`7 to add, 0 to change, 0 to destroy`) ve `check-plan-guards.mjs` (`exit 0`) geçti.
- [x] **2. [AWS]** Deployment öncesinde `eu-north-1` bölgesinde `valkey` `9.1` ve `cache.t4g.micro` uyumluluğunu ElastiCache API/CLI üzerinden kontrol et.
    - **Yapılanlar:** Salt-okunur AWS CLI (`eu-north-1`) ile `describe-cache-engine-versions` (`Engine = valkey`, `EngineVersion = 9.1` / `9.1.0`, `CacheParameterGroupFamily = valkey9`), `describe-engine-default-parameters` (`reserved-memory-percent`, `maxmemory-policy` [`allkeys-lru`, `noeviction`], `maxmemory-samples = 3`, `appendonly = no`) ve `describe-reserved-cache-nodes-offerings --cache-node-type cache.t4g.micro` (`valkey` desteği) doğrulandı.
- [x] **3. [AWS]** `service apply` sonrasında her üç replication group'ta etkin durability modunun `disabled` olduğunu ve gerçek `maxmemory` değerini (~256 MiB/node) kontrol et.
    - **Doğrulama:** `aws elasticache describe-replication-groups --region eu-north-1` çıktısında 3 grubun `available`, `MultiAZ=enabled`, `AutomaticFailover=enabled` ve durability `disabled` olduğunu doğrula.
    - **Yapılanlar:** `terragrunt --working-dir infrastructure/environments/production/service apply` (`7 added, 0 changed, 0 destroyed`) tamamlandı ve `service/terraform.tfstate` altında `7` yönetilen + `3` `data` kaynağı ile 3 store'un `primary_endpoint_address` (`port = 6379`) çıktıları doğrulandı. Salt-okunur AWS CLI kontrolleriyle (`describe-replication-groups`, `describe-cache-clusters --show-cache-node-info`, `describe-cache-parameters`) her 3 grupta `Status = available`, `MultiAZ = enabled`, `AutomaticFailover = enabled`, `ClusterEnabled = false`, `Engine = valkey` (`9.1.0`), `cache.t4g.micro`, farklı AZ'lerde 2 node (`eu-north-1b`/`eu-north-1c`), `AtRestEncryptionEnabled = true`, `TransitEncryptionEnabled = false`, `AuthTokenEnabled = false`, aktif `valkey-sg`, `in-sync` parameter group'lar, `reserved-memory-percent = 50` (512 MiB node RAM üzerinde ~256 MiB/node efektif `maxmemory`), `maxmemory-policy` (`cache: allkeys-lru`, `session`/`rate_limit: noeviction`), `maxmemory-samples = 3` ve `appendonly = no` (durability kapalı) doğrulandı. Sonraki `service plan` `No changes` ve `show -json` denetimi `0` yasak secret kaynağı / `0` düz metin parola döndü.

---

### [x] 2.6. Backup ve recovery yapılandırması

#### Ön Koşul

Bölüm 2.4 ve 2.5 ile birlikte yapılandırılır.

#### Özet

RDS için 7 günlük retention/PITR, Valkey session ve rate-limit için 7 günlük snapshot retention (cache kapalı) ve çakışmayan UTC backup/maintenance pencereleri ayarlanır.

#### Amaç

Veri kaybı riskini yönetilebilir seviyede tutmak, bakım pencerelerinin servisleri aynı anda etkilemesini önlemek ve gereksiz snapshot maliyeti üretmemek.

#### Kazanım

Çakışmasız yedekleme/bakım takvimi ve aktif PITR/deletion protection koruması.

#### Teknik Kararlar

| Kaynak            | Backup window (UTC) | Maintenance window (UTC) |
| ----------------- | ------------------- | ------------------------ |
| PostgreSQL        | `01:00-01:30`       | `sun:03:00-sun:04:00`    |
| Valkey Session    | `01:30-02:30`       | `sun:04:00-sun:05:00`    |
| Valkey Rate Limit | `02:30-03:30`       | `sun:05:00-sun:06:00`    |
| Valkey Cache      | Kapalı              | `sun:06:00-sun:07:00`    |

- RDS Multi-AZ DB Cluster: `backup_retention_period = 7`; AWS-native otomatik günlük backup, PITR ve deletion protection etkin. `skip_final_snapshot = false`; kontrollü silmede benzersiz final snapshot identifier sağla.
- Valkey cache için `snapshot_retention_limit = 0`, session ve rate-limit için `snapshot_retention_limit = 7` kullan.
- Single-region, Multi-AZ ve backup/restore yaklaşımını kullan. Ayrı backup bucket, cross-region replication, AWS Backup ve özel backup/restore otomasyonu oluşturma. Otomatik retention manuel/final snapshot'ları silmez. RPO/RTO ve ayrıntılı operasyonel recovery politikaları bu planın kapsamı dışındadır.

#### Eylem Planı

- [x] **1. [Proje]** `foundation` (PostgreSQL) ve `service` (Valkey) Terraform tanımlarında yukarıdaki tabloya uygun backup/maintenance pencerelerini, `backup_retention_period = 7`, `skip_final_snapshot = false` ve `snapshot_retention_limit` (cache: `0`, session/rate-limit: `7`) ayarlarını uygula.
    - **Doğrulama:** Terraform planında pencerelerin çakışmadığını, cache snapshot retention'ın `0` ve diğerlerinin `7` olduğunu doğrula.
    - **Yapılanlar:** PostgreSQL (`foundation`) tarafı Bölüm `2.4`'te (`backup_retention_period = 7`, `preferred_backup_window = "01:00-01:30"`, `preferred_maintenance_window = "sun:03:00-sun:04:00"`, `skip_final_snapshot = false`, `copy_tags_to_snapshot = true`, `deletion_protection = true`), Valkey (`service`) tarafı Bölüm `2.5`'te (`cache`: `snapshot_retention_limit = 0`, `sun:06:00-sun:07:00`; `session`: `7`, `01:30-02:30`, `sun:04:00-sun:05:00`; `rate_limit`: `7`, `02:30-03:30`, `sun:05:00-sun:06:00`) çakışmasız olarak uygulandı.
- [x] **2. [AWS]** `foundation` ve `service` kurulumu sonrasında RDS ve Valkey kaynaklarında backup/maintenance pencereleri ile PITR/deletion protection durumunu kontrol et.
    - **Doğrulama:** RDS ve ElastiCache kaynak detaylarında belirlenen UTC pencerelerinin ve retention değerlerinin aktif olduğunu doğrula.
    - **Yapılanlar:** RDS (`foundation`) canlı doğrulaması Bölüm `2.4`'te (`BackupRetentionPeriod = 7`, `01:00-01:30`, `sun:03:00-sun:04:00`, `DeletionProtection = true`, PITR aktif), ElastiCache for Valkey (`service`) canlı doğrulaması Bölüm `2.5`'te (`cache`: `SnapshotRetentionLimit = 0`, `sun:06:00-sun:07:00`; `session`: `7`, `01:30-02:30`, `sun:04:00-sun:05:00`; `rate-limit`: `7`, `02:30-03:30`, `sun:05:00-sun:06:00`) tamamlandı.

---

### [x] 2.7. S3 asset bucket

#### Ön Koşul

Bölüm 2.1 tamamlanmış olmalı.

#### Özet

`service` state'i içinde private, Block Public Access, versioning ve SSE etkin S3 Standard asset bucket'ı, upload CORS kuralları ve pending/multipart lifecycle politikaları oluşturulur.

#### Amaç

Kullanıcı avatarlarının güvenli presigned upload/multipart akışıyla yüklenmesini ve sahipsiz kalan geçici dosyaların otomatik temizlenmesini sağlamak.

#### Kazanım

Sıkı IAM/CORS sınırlarına sahip, public erişime kapalı ve otomatik çöp temizlik kuralları tanımlı asset depolama katmanı.

#### Teknik Kararlar

| S3 lifecycle                  | Değer    |
| ----------------------------- | -------- |
| Pending avatar expiration     | 7 gün    |
| Incomplete multipart abort    | 1 gün    |
| Noncurrent version expiration | 7 gün    |
| Expired delete marker cleanup | Enabled  |
| Permanent object expiration   | Disabled |

- Uygulamanın asset bucket'ını ilk API yayınında `service` state'i oluşturur.
- Private, environment bazlı S3 Standard bucket; Block Public Access, encryption, versioning. Bucket yalnız CDN üzerinden sunulabilir dosyaları içerir; hassas dosyalar ayrı private bucket'ta tutulmalı.
- Doğrudan S3 presigned upload (maksimum 5 dakika); URL ve signed header'ları değiştirme. ECS task role yetkilerini yalnız bu asset bucket'ına ve uygulamanın gerçek storage operasyonlarına sınırlandır (bucket-agnostic Read/Write); conditional write/overwrite korumasını multipart ve copy işlemlerini bozmadan doğrula.
- CORS: gerçek frontend origin allowlist, `PUT`, upload sözleşmesindeki header'lar, exposed `ETag`, preflight max age 300s.
- Pending lifecycle süresinin invitation/upload ve background job yaşam döngülerine uygunluğunu doğrula; halen referans verilen object'leri silme. Permanent object temizliğinin sahibi uygulamadır. CDN ve cache configuration'ı Bölüm 3.5'te uygulanır.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/service/` içinde private S3 Standard asset bucket, Block Public Access, versioning, SSE, frontend origin allowlist'li CORS (`PUT`, `ETag` exposed, max age 300s) ve tablodaki lifecycle kurallarını tanımla.
    - **Yapılanlar:** `infrastructure/modules/service/storage/` paylaşılan alt modülü (`versions.tf`, `variables.tf`, `locals.tf`, `main.tf`, `iam.tf`, `outputs.tf`) oluşturuldu, `infrastructure/modules/service/` kök modülüne bağlandı ve `infrastructure/environments/production/service/` altında izlenen `local.hcl.example` + gitignored `local.hcl` üzerinden `asset_cors_allowed_origins` girdisi tanımlandı. Private S3 Standard asset bucket (`force_destroy = false`), Block Public Access (4×`true`), `BucketOwnerEnforced`, versioning (`Enabled`), SSE-S3 (`AES256`), TLS-only (`DenyInsecureTransport`) bucket policy, CORS (`PUT`, `content-type`/`if-none-match`/`cache-control`/`content-length`, `ETag` exposed, `300s`, wildcard'sız gerçek frontend origin allowlist) ve 4 lifecycle kuralı (`expire-pending-objects` `pending/` 7 gün, `abort-incomplete-multipart` 1 gün, `expire-noncurrent-versions` 7 gün, `cleanup-expired-delete-markers` etkin; `avatar/` permanent prefix için expiration yok) yapılandırıldı.
- [x] **2. [Proje]** ECS task role IAM policy'sini yalnızca bu asset bucket'ına ve uygulamanın kullandığı gerçek storage operasyonlarına (bucket-agnostic Read/Write) sınırlandır.
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/service validate` ve `plan` çıktısında Block Public Access'in tüm bayraklarının `true` olduğunu, permanent prefix için expiration kuralı bulunmadığını ve CORS/lifecycle değerlerinin tabloyla eşleştiğini doğrula.
    - **Yapılanlar:** `infrastructure/modules/service/data.tf` içine `data.aws_iam_role.ecs_runtime` (cross-layer AWS data source discovery) eklendi ve `infrastructure/modules/service/storage/iam.tf` içinde `nestjs-skeleton-production-ecs-runtime-s3` inline IAM policy'si 2 bucket-agnostic statement ile tanımlandı: `ReadAssetBucketAndObjects` (`s3:ListBucket` + `s3:GetObject`) ve `WriteAssetObjects` (`s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload`); yönetim/yıkım yetkisi verilmedi. `terraform fmt -check -recursive infrastructure/`, `service validate`, saved plan (`9 to add, 0 to change, 0 to destroy`; mevcut Valkey kaynaklarında sıfır değişiklik) ve `check-plan-guards.mjs` (`exit 0`, 18 resource change) doğrulandı.
- [x] **3. [AWS]** `service apply` sonrasında S3 bucket politika, CORS ve lifecycle ayarlarını kontrol et (canlı upload/conditional write doğrulamaları [Post-Deployment Plan](3-post-deployment.md) kapsamında [Issue #19](https://github.com/ersinware/nestjs-skeleton/issues/19) ile yapılır).
    - **Doğrulama:** `aws s3api get-public-access-block`, `get-bucket-cors` ve `get-bucket-lifecycle-configuration` çıktılarının Terraform tanımıyla birebir eşleştiğini doğrula.
    - **Yapılanlar:** `terragrunt --working-dir infrastructure/environments/production/service apply` hatasız tamamlandı (`9 added, 0 changed, 0 destroyed`) ve `asset_bucket_name`, `asset_bucket_arn`, `asset_bucket_regional_domain_name` çıktıları üretildi. Salt-okunur 8 AWS CLI doğrulaması (`get-public-access-block`, `get-bucket-ownership-controls`, `get-bucket-versioning`, `get-bucket-encryption`, `get-bucket-cors`, `get-bucket-lifecycle-configuration`, `get-bucket-policy`, `aws iam get-role-policy`) Terraform sözleşmesiyle birebir eşleşti; ardından çalıştırılan `service plan` `No changes` ile sıfır drift doğruladı.
    - **Kalanlar:** CloudFront OAC bucket policy ifadesi Bölüm `3.5`'te eklenecek; canlı upload/conditional write testleri [Post-Deployment Plan](3-post-deployment.md) ([Issue #19](https://github.com/ersinware/nestjs-skeleton/issues/19)) kapsamında yapılacak.

---

## [ ] 3. Release altyapısı

İlk Migration task tanımı `foundation` apply sırasında kaydedilir. İlk `service` apply işlemini, operatör veritabanı hazırlığını tamamladıktan sonra deployment workflow’u yapar.

### [x] 3.1. Container images

#### Ön Koşul

Bölüm 1.2 (Docker Buildx ARM64) ve Bölüm 2.3 (ECR) tamamlanmış olmalı.

#### Özet

API (`production` target), `migration`, OpenTelemetry Collector ve Fluent Bit container image'ları `linux/arm64` için üretilir, commit SHA ile etiketlenir, immutable digest ile ECS revision'larına bağlanır ve ECR lifecycle politikası uygulanır.

#### Amaç

Lokal doğrulama ile AWS production arasında birebir aynı ARM64 imaj yapısını kullanmak ve geri alınabilir (rollback) release'ler için aktif/önceki digest'leri korumak.

#### Kazanım

Non-root, minimum capability'li, immutable digest tabanlı ve otomatik eski imaj temizliği güvenli container release hattı.

#### Teknik Kararlar

- ECS Fargate Linux ARM64; API ve pg-boss worker aynı service/task içinde. AWS production kapasitesini lokal/CI configuration'ına taşıma; ölçülmüş ihtiyaç olmadan kaynakları büyütme. NestJS production ve ayrı migration image'ını aynı commit'ten üret. Lokal production rehearsal ve gelecekteki AWS development aynı production-grade image yapısını kullanır.
- Collector ve Fluent Bit image/configuration'larını mevcut hazırlık planına uygun kullan. Container'ları non-root çalıştır; gereksiz Linux capabilities kaldır, uygulama ve sidecar uyumluluğunu doğrula.
- Foundation’ın hazırladığı ECR release deposunda her imajı türü ve tam commit SHA’sıyla etiketle (ör. `migration-<sha>`). ECS revision’larında immutable digest kullan. Build adımı aynı etiketi bulursa digest’i kullanır, eksik imajı derleyip yükler. ECR cleanup: untagged image 7 gün, aktif ve önceki 3 başarılı release hedefini koru; lifecycle policy'nin aktif ve rollback digest'lerini silmediğini doğrula.

#### Eylem Planı

- [x] **1. [Proje]** `foundation` lokal build adımı ve GitHub Actions build adımı için: önce ECR'da `<tip>-<sha>` etiketini kontrol eden, varsa digest'i yeniden kullanan, yoksa `linux/arm64` olarak build edip push eden mekanizmayı oluştur.
    - **Yapılanlar:** Sıfır dış bağımlılıklı Node.js CLI `infrastructure/script/publish-ecr-images.mjs` (`chmod +x`, `umask 077`) ve `infrastructure/script/publish-ecr-images.spec.ts` (22 Vitest birim testi) oluşturuldu. `<tip>-<sha>` (`^[0-9a-f]{40}$`) etiketini `aws ecr describe-images` ile sorgular; varsa mevcut immutable digest'i `[REUSED]` olarak döndürür, yoksa tek seferlik `aws ecr get-login-password | docker login --password-stdin` ardından `docker buildx build --platform linux/arm64 --provenance=false --sbom=false --push` ile yükleyip digest'i doğrulayarak `[PUSHED]` ve makine-okunur JSON (`stdout` / `--output-json`) üretir.
    - **Kalanlar:** GitHub Actions deployment workflow'undan `publish-ecr-images.mjs` çağrısı Bölüm `4.1`'de bağlanacaktır.
- [x] **2. [Proje]** ECS task definition şablonlarında container'ların non-root çalışmasını ve gereksiz Linux capabilities'lerin kaldırılmasını yapılandır.
    - **Yapılanlar:** 4 container hedefinin tamamı (`api` `1000:1000`, `migration` `10001:10001`, `otel-collector` `10001:10001`, `fluent-bit` `10002:10002`) `linux/arm64` mimarisinde build edilip `--cap-drop=ALL --security-opt=no-new-privileges` altında lokalde fiilen doğrulandı (mevcut Dockerfile'lar tam uyumlu olduğu için ek değişiklik gerekmedi). ECS task definition'ları için sayısal `user` (`UID:GID`) ve `linuxParameters.capabilities.drop = ["ALL"]` güvenlik sözleşmesi kesinleştirildi.
    - **Kalanlar:** Bu güvenlik sözleşmesi Migration task definition'ına Bölüm `3.2`'de, API task definition'ına Bölüm `3.3`'te uygulanacaktır.
- [x] **3. [Proje]** ECR repository lifecycle policy'sini (untagged image 7 gün; aktif ve önceki 3 başarılı release hedefini koruyacak şekilde) Terraform'da tanımla.
    - **Doğrulama:** Lifecycle policy simülasyonunda aktif ve önceki 3 başarılı release etiket/digest'lerinin silinmediğini doğrula. Üretilen imajların `linux/arm64` mimarisinde ve non-root kullanıcıyla çalıştığını doğrula.
    - **Yapılanlar:** `infrastructure/modules/foundation/ecr/main.tf` içinde `aws_ecr_lifecycle_policy.release` 5 öncelikli kuralla (`rulePriority` 1: `untagged` `sinceImagePushed` 7 gün; `rulePriority` 2–5: `api-`, `migration-`, `otel-collector-`, `fluent-bit-` prefix'leri için bağımsız `imageCountMoreThan: 4`) tanımlandı; `default` olmadan strict integer `validation`'lı `ecr_untagged_retention_days` (`>= 1`) ve `ecr_retained_images_per_type` (`>= 4`) değişkenleri `ecr` → `foundation` → `production/foundation/terragrunt.hcl` (`7` / `4`) üzerinden bağlandı. Statik kontroller, targeted plan (`1 to add, 0 to change, 0 to destroy`), `check-plan-guards.mjs` (`exit 0`), canlı `apply`, `aws ecr get-lifecycle-policy` ve `get-lifecycle-policy-preview` (`COMPLETE`, `expiringImageTotalCount: 0`) ile doğrulandı.
- [x] **4. [AWS]** İlk `foundation apply` sırasında `migration-<sha>` ve Fluent Bit imajlarının ECR'a push edildiğini ve digest'lerin task definition'a yazıldığını kontrol et.
    - **Doğrulama:** `aws ecr describe-images` çıktısında `linux/arm64` manifest ve beklenen `<tip>-<sha>` etiketlerinin mevcut olduğunu doğrula.
    - **Yapılanlar:** HEAD SHA (`b11e38bfdf00bc5e62fc1717e73169c3426f439c`) ile `publish-ecr-images.mjs` canlı ECR deposuna karşı art arda 2 kez çalıştırılarak `migration` (`sha256:1793e148e0e318194124e874bd584b06b578075d86c3a143eb298d1715cbf376`) ve `fluent-bit` (`sha256:747e857db485247acd527d13d0bb723c52151be6099ba1478a08a6ed73bf57dd`) için `[PUSHED]` → `[REUSED]` idempotency'si, `aws ecr describe-images` ile tekil OCI manifest ve sıfır untagged attestation artığı, `docker buildx imagetools inspect` ile her iki imajın `linux/arm64` olduğu doğrulandı.
    - **Kalanlar:** Immutable digest'lerin Migration task definition'a yazılması Bölüm `3.2`'de, API task definition'a yazılması Bölüm `3.3`'te tamamlanacaktır.

---

### [x] 3.2. PostgreSQL erişimi ve Migration task'ı

#### Ön Koşul

Bölüm 2.1, 2.2, 2.4 ve 3.1 tamamlanmış olmalı.

#### Özet

Yetkili operatörün CloudShell VPC üzerinden RDS writer'a `psql` ile bağlanıp rolleri/grant'leri uygulaması ve `0,5 vCPU / 1.024 MiB RAM` kaynaklı standalone Fargate Migration task'ının `npm run db:migrate:init` çalıştırması yapılandırılır.

#### Amaç

DDL yetkisini API runtime'ından ayırmak, ilk şema ve izin kurulumunu kontrollü gerçekleştirmek ve her deployment'ta güvenli migration yürütmek.

#### Kazanım

İzole migration çalıştırma altyapısı, en az ayrıcalıklı DB rol/grant modeli ve `INITIAL_ROOT_EMAIL` ile otomatik ilk root admin davet akışı.

#### Teknik Kararlar

- Yetkili operatör, RDS VPC'sinde NAT erişimli private subnet ve ayrı security group ile CloudShell VPC oturumu açar. Aynı VPC'deki RDS writer'a `psql` üzerinden bağlanır. Rol kurulumu, parola ataması ve nesne grant'leri bu oturumdan yapılır. [Operatör kılavuzu](postgresql/README.md) · [AWS CloudShell VPC](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html)
- Terraform, [migration image](1-pre-deployment.md) için bir standalone Fargate task definition, private ağ erişimi ve gereken IAM izinlerini kurar. Container, SSM'den aldığı writer URL'siyle `app_migration` olarak `npm run db:migrate:init` çalıştırır. Migration task'ını ilk sürümde operatör ECS konsolundan, sonraki sürümlerde deployment workflow'u `ecs:RunTask` ile başlatır. Deployment yetkisini ilgili cluster, Migration task definition ve gereken `iam:PassRole` izinleriyle sınırlandır.
- Başarı için ECS task'ının durmasını ve Migration container'ının exit code `0` vermesini bekle. Task başlatma hatası, eksik exit code veya başarısız migration API rollout'unu durdurur. [ECS RunTask](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RunTask.html) · [ECS tasks-stopped](https://docs.aws.amazon.com/cli/latest/reference/ecs/wait/tasks-stopped.html)
- Zorunlu `INITIAL_ROOT_EMAIL` ortam değişkenini her yayında tüm API task'larında aynı adrese ayarla. Veritabanı hazırlığından sonra NestJS API startup'ı bu adres admin hesaplarında kayıtlı değilse mevcut admin davet akışını başlatır. [Pre-Deployment Plan, bölüm 13](1-pre-deployment.md)
- One-off task: 0,5 vCPU (`cpu: 512`), 1.024 MiB RAM. Log forwarding dahil kapasiteyi doğrula (Bölüm 4.2).

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/foundation/` içinde standalone Fargate Migration task definition'ı (`cpu: 512`, `memory: 1024`), private subnet/security group erişimini, `app_migration` SSM `SecureString` referansını ve Bölüm 4.2'ye uygun non-essential Fluent Bit sidecar'ını tanımla.
    - **Yapılanlar:** `infrastructure/modules/foundation/ecs/` (`main.tf`, `variables.tf`, `outputs.tf`) oluşturuldu ve `infrastructure/modules/foundation/` ile `infrastructure/environments/production/foundation/terragrunt.hcl` üzerinden bağlandı: `nestjs-skeleton-production-cluster` (`containerInsights = "enabled"`, `FARGATE` capacity provider), `terraform_data.publish_migration_images` (`publish-ecr-images.mjs`) + `data "aws_ecr_image"` (`@sha256:...` immutable digest çözümlemesi) ve `nestjs-skeleton-production-migration:1` standalone Fargate task definition (`cpu: 512`, `memory: 1024`, `LINUX/ARM64`, `ecs-migration-execution-role` / `ecs-migration-role`, essential `migration` [`10001:10001`, `capabilities.drop = ["ALL"]`, `DATABASE_URL` ← `db/migration-url` SSM secret, `awsfirelens`, `dependsOn: fluent-bit START`] + non-essential `fluent-bit` [`10002:10002`, `memory: 256`, `capabilities.drop = ["ALL"]`, ECS varsayılan `stopTimeout`, FireLens + `observability/loki-*` SSM secrets]). Canlı `foundation apply` (`RELEASE_SHA=b11e38bfdf00bc5e62fc1717e73169c3426f439c`, `[REUSED]`) ve `aws ecs describe-clusters` / `describe-task-definition` ile doğrulandı.
    - **Kalanlar:** Fluent Bit özel üretim ana config geçişi (`forward` input, `512M` filesystem buffer, `Grace: 20s`, `storage.backlog.flush_on_shutdown: on`) Bölüm `4.2`'de tamamlanacaktır.
- [x] **2. [Proje]** Deployment IAM rolünün `ecs:RunTask` ve `iam:PassRole` yetkilerini yalnızca ilgili ECS cluster ve Migration task definition ile sınırlandır.
    - **Yapılanlar:** `infrastructure/modules/bootstrap/iam.tf` içindeki `github_deployment_permissions_policy` 5 sıkılaştırılmış statement'a bölündü: `ECSRunMigrationTask` (`ecs:RunTask` yalnız `task-definition/nestjs-skeleton-production-migration:*` ve `ArnEquals ecs:cluster` → `nestjs-skeleton-production-cluster` koşuluyla), `ECSInspectMigrationAndTasks`, `ECSDeployAPIService`, `ECSManageTaskDefinitions` ve `PassECSRoles` (yalnız 4 ECS rolü + `ecs-tasks.amazonaws.com`). Saved plan + `check-plan-guards.mjs` (`exit 0`), canlı `bootstrap apply` (`0 added, 1 changed, 0 destroyed`) ve `aws iam get-role-policy` ile doğrulandı.
- [x] **3. [Proje]** API task definition'ında `INITIAL_ROOT_EMAIL` ortam değişkenini tüm task'larda aynı adrese ayarlayacak şekilde tanımla.
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/foundation validate` çıktısında Migration task'ının `512` CPU / `1024` RAM ve yalnızca `app_migration` SSM parametresine erişim yetkisi olduğunu doğrula.
    - **Yapılanlar:** `INITIAL_ROOT_EMAIL` yapılandırma sözleşmesi `service` katmanında hazırlandı: `infrastructure/environments/production/service/local.hcl.example` (`root@example.com`), gitignored `service/local.hcl`, `infrastructure/environments/production/service/terragrunt.hcl` ve strict e-posta regex doğrulamalı (`default`'suz) `infrastructure/modules/service/variables.tf` (`variable "initial_root_email"`). `terraform fmt -check`, `terragrunt hcl fmt --check`, üç katman için `terragrunt validate` ve `bootstrap`/`foundation` saved plan + `check-plan-guards.mjs` (`exit 0`, sıfır düz metin secret sızıntısı) doğrulandı.
    - **Kalanlar:** `var.initial_root_email` girdisinin API container `environment` listesine (`INITIAL_ROOT_EMAIL`) bağlanması, API task definition'ın tanımlandığı Bölüm `3.3`'te tamamlanacaktır.
- [x] **4. [AWS]** İlk kurulumda CloudShell VPC oturumu (NAT erişimli private subnet ve operatör security group'u ile) açıp `psql` ile RDS writer'a bağlanarak [01-before-migration.sql](postgresql/01-before-migration.sql) ve `\password` atamalarını, ECS Migration task'ı sonrası ise [02-after-migration.sql](postgresql/02-after-migration.sql) dosyasını çalıştır.
    - **Doğrulama:** CloudShell `psql` üzerinde `app_runtime` ve `app_replica` rollerinin kendi izinli nesnelerine bağlanabildiğini ve runtime'ın DDL yetkisi olmadığını doğrula. İlk ECS Migration task'ının exit code `0` ile tamamlandığını doğrula.
    - **Yapılanlar:** Grafana Cloud Loki SSM parametreleri (`observability/loki-host`, `loki-instance-id`, `loki-token`) `eu-north-1` SSM Parameter Store'da oluşturularak `POST /loki/api/v1/push` (`HTTP 204`) ile canlı doğrulandı. CloudShell VPC oturumunda (`psql 16.16`, private ECS subnet + `cloudshell-operator-sg`) `rds_admin` ile `01-before-migration.sql` çalıştırıldı (`COMMIT`), `scram-sha-256` ile `app_migration`, `app_runtime` ve `app_replica` parolaları SSM URL'leriyle eşleştirildi ve 3 rolün canlı bağlantısı doğrulandı. Ardından `nestjs-skeleton-production-migration:1` task'ı private ECS subnet'leri (`assignPublicIp=DISABLED`) ve `ecs-migration-sg` ile çalıştırıldı (`lastStatus = STOPPED`, `migration` `exitCode = 0`, `fluent-bit` `exitCode = 0`; loglar Grafana Cloud Loki'de doğrulandı). Son olarak CloudShell VPC `psql`'de `02-after-migration.sql` çalıştırıldı (`COMMIT`); `app_runtime` (writer) üzerinde `admin.admin` (`0` satır) ve `pgboss.queue` (`21` queue) sorguları başarılı olup `CREATE TABLE` (`permission denied for schema admin`) reddedildi; `app_replica` (reader) üzerinde `admin.admin` (`password IS NOT NULL`), `"user"."user"` ve `audit.audit` okumaları başarılı olup `UPDATE` (`cannot execute UPDATE in a read-only transaction`) reddedildi.
    - **Kalanlar:** Mola için `module.rds` geçici olarak silindiğinden, `foundation apply` ile RDS yeniden ayağa kaldırıldıktan sonra sıfır veritabanı üzerinde `01-before-migration.sql` → `\password` atamaları → ECS Migration task'ı → `02-after-migration.sql` adımları tekrar çalıştırılacaktır.

---

### [x] 3.3. ECS task template ve kaynak yönetimi

#### Ön Koşul

Bölüm 2.4 ve 3.1 tamamlanmış olmalı.

#### Özet

API task'ı için `1 vCPU / 2.048 MiB RAM` kapasite dağılımı (NestJS + OTel Collector + Fluent Bit), bellek/heap sınırları ve PostgreSQL writer/reader connection pool bütçeleri yapılandırılır.

#### Amaç

Ortak task belleğini sidecar'larla çakışmadan yönetmek ve autoscaling / rolling release sırasında PostgreSQL bağlantı limitini aşmamak.

#### Kazanım

Öngörülebilir CPU/RAM paylaşımı, doğru ayarlanmış Node/Go/Fluent Bit bellek eşikleri ve RDS kapasitesiyle uyumlu bağlantı bütçesi.

#### Teknik Kararlar

- Task başına 1 vCPU (`cpu: 1024`), 2.048 MiB RAM (`memory: 2048`), varsayılan 20 GiB task-local ephemeral storage. `memoryReservation` tanımlama.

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

##### Database connection pool

| Environment variable         | Değer |
| ---------------------------- | ----: |
| `DATABASE_POOL_SIZE`         |    10 |
| `DATABASE_REPLICA_POOL_SIZE` |    15 |
| `JOB_QUEUE_POOL_SIZE`        |    15 |
| `DATABASE_CONNECT_TIMEOUT`   |    2s |
| `DATABASE_STATEMENT_TIMEOUT` |    4s |
| `DATABASE_QUERY_TIMEOUT`     |    5s |
| `DATABASE_IDLE_TIMEOUT`      |   30s |
| `DATABASE_MAX_LIFETIME`      | 1800s |

- Mevcut worker concurrency ve batch size değerlerini koru. Queue pool, sekiz transactional worker ve dedicated LISTEN/NOTIFY bağlantısı dahil diğer queue işlemlerini karşılamalı; pool bekleme süresini doğrula.

##### Database connection budget

- Task başına writer pool üst sınırı 25 (primary 10 + job queue 15), reader pool üst sınırı 15.

| Senaryo                  | Task | Writer | Reader toplamı |
| ------------------------ | ---: | -----: | -------------: |
| Normal çalışma           |    2 |     50 |             30 |
| Maksimum autoscaling     |    3 |     75 |             45 |
| Normal rolling release   |    3 |     75 |             45 |
| Maksimum rolling release |    4 |    100 |             60 |

- Bunlar teorik application pool üst sınırlarıdır, kesin toplam DB bağlantı sayısı değildir. Migration, yönetim, AWS/sistem ve ayrılmış bağlantıları, kapanan task'ların bağlantılarını ve bağlantıların reader'lar arasında dengesiz dağılımını ayrıca hesaba kat. Tek reader kalması durumunda reader bütçesini karşıla.
- Production trafiğini açmadan writer ve reader'larda gerçek `max_connections`, `reserved_connections` ve `superuser_reserved_connections` değerleri ile kullanılabilir kapasiteyi doğrula. Yetersizlik halinde kapasite veya pool değişikliği için onay al. Pool saturation ve kaynak baskısını [Post-Deployment Plan](3-post-deployment.md) kapsamında ölç.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/service/` içindeki API ECS task definition template'inde `cpu: 1024`, `memory: 2048`, 870/77/77 CPU dağılımını, sidecar 256 MiB hard limitlerini, NestJS/OTel bellek değişkenlerini (`GOMEMLIMIT=160MiB` Dockerfile'dan çıkarıldığı için OTel Collector container `environment` listesine açıkça eklenir) ve yukarıdaki tüm DB pool environment variable'larını tanımla (`memoryReservation` ve NestJS hard `memory` tanımlama).
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/service validate` çıktısında task definition parametrelerinin ve tüm environment variable değerlerinin tablolarla birebir eşleştiğini doğrula.
    - **Yapılanlar:** `infrastructure/modules/service/ecs/` (`main.tf`, `api-env.tf`, `variables.tf`) oluşturuldu; statik non-secret API ortam değişkenleri `infrastructure/environments/production/api-env.hcl` içinde, SSM parametre yolları ise `infrastructure/ssm-parameters.json` tek kaynağında toplandı. `api` (`cpu: 870`, hard `memory` yok, `1000:1000`, `/api/health/live` liveness `healthCheck`), `otel-collector` (`cpu: 77`, `memory: 256`, `10001:10001`, `GOMEMLIMIT=160MiB`) ve `fluent-bit` (`cpu: 77`, `memory: 256`, `10002:10002`, FireLens) container'ları `capabilities.drop = ["ALL"]` ve immutable `@sha256:...` digest'leriyle tanımlandı; `env.validation.ts` içindeki tüm zorunlu alanlar (`INITIAL_ROOT_EMAIL` dahil), replica alanları ve `NODE_OPTIONS=--max-old-space-size=768` eksiksiz eşlendi (`JOB_QUEUE_DLQ_MONITOR_ENABLED="false"`). `terraform fmt -check`, `terragrunt hcl fmt --check`, üç katman (`bootstrap`/`foundation`/`service`) `validate`, `provision-ssm-secrets.spec.ts` (`19/19`) ve `check-plan-guards.mjs` doğrulandı.
    - **Kalanlar:** Çok replikalı production servisinde DLQ metrik çiftlenmesini önlemek için `JOB_QUEUE_DLQ_MONITOR_ENABLED="false"` ayarlandı; ileride production DLQ izlemesi için tek replikalı ayrı monitor task'ı veya PostgreSQL advisory lock tabanlı leader-election değerlendirilecektir.
- [x] **2. [AWS]** Task definition kaydı sırasında ECS API'nin 870/77/77 CPU dağılımını kabul ettiğini doğrula (reddederse değişiklik için onay al).
    - **Yapılanlar:** `service apply` ile `api`, `otel-collector` ve `fluent-bit` ARM64 imajları ECR'a push edilip `nestjs-skeleton-production-api:1` kaydedildi. `aws ecs describe-task-definition --task-definition nestjs-skeleton-production-api --region eu-north-1` çıktısında `status: "ACTIVE"`, `cpu: "1024"`, `memory: "2048"`, `LINUX/ARM64`, `870/77/77` CPU dağılımı, `256` MiB sidecar bellek limitleri, NestJS hard `memory` / `memoryReservation` / `stopTimeout` yokluğu, `@sha256:...` digest'leri, `capabilities.drop: ["ALL"]`, `api` liveness `healthCheck` ve tüm `environment`/`secrets` eşlemeleri doğrulandı. `service show -json` ve `service plan` üzerinde `0` beklenmeyen drift ve `0` düz metin secret sızıntısı doğrulandı.
    - **Kalanlar:** Maliyet kontrolü için geçici kapatılan `module.valkey` ve `aws_ecs_task_definition.api` bir sonraki `service apply` ile (güncellenen `DATABASE_REPLICA_POOL_SIZE="15"` dahil) tekrar oluşturulacaktır.
- [x] **3. [AWS]** Production trafiğini açmadan önce CloudShell `psql` üzerinden writer ve reader instance'larda gerçek `max_connections`, `reserved_connections` ve `superuser_reserved_connections` değerlerini sorgulayıp 4 task'lık maksimum rolling release bütçesiyle (100 writer / 60 reader + sistem/migration/operatör bağlantıları) uyumluluğunu doğrula.
    - **Doğrulama:** ECS task definition kaydının hatasız tamamlandığını ve RDS kullanılabilir bağlantı kapasitesinin üst sınırları karşıladığını doğrula.
    - **Yapılanlar:** CloudShell VPC oturumunda `rds_admin` ile `db.c6gd.medium` (PostgreSQL 18.7 Multi-AZ cluster) writer (`10.0.33.108`, `pg_is_in_recovery() = f`) ve reader (`10.0.34.103`, `pg_is_in_recovery() = t`) düğümlerinde `max_connections = 179`, `reserved_connections = 2`, `superuser_reserved_connections = 3` ölçüldü (`174` kullanılabilir non-superuser bağlantı/düğüm). Ölçüm sonrası read-heavy trafik için `DATABASE_REPLICA_POOL_SIZE` tüm ortam dosyalarında `10 → 15` olarak güncellendi; 4 task'lık maksimum rolling release bütçesi writer'da `100 / 174` (`+74` marj) ve tek reader kalsa bile reader'da `60 / 174` (`+114` marj) ile güvenli biçimde doğrulandı.

---

### [x] 3.4. ECS service, autoscaling ve health check

#### Ön Koşul

Bölüm 2.1 ve 3.3 tamamlanmış olmalı.

#### Özet

Terraform'un initial service/autoscaling altyapısını, CD'nin ise task revision ve rolling deployment'ı yönettiği (`ignore_changes = [task_definition, desired_count]`) ECS service, Target Tracking autoscaling, `/api/health/live` (`204`) health check ve graceful shutdown süreleri kurulur.

#### Amaç

Terraform ile CD arasındaki sahiplik çakışmasını önlemek, hatalı sürümlerde otomatik rollback sağlamak ve kapatılan task'larda aktif HTTP/job işlemlerini zararsız tamamlamak.

#### Kazanım

Üç AZ'ye dengeli dağılan, Circuit Breaker korumalı, sıfır kesintiye yakın rolling update ve graceful draining yapabilen ECS servisi.

#### Teknik Kararlar

- Terraform AWS altyapısı, ECS service, task template (CPU/RAM/container configuration) ve autoscaling politikalarını yönetir. CD image digest ile task definition revision kaydeder ve rolling deployment yapar; template değişikliğinde yeni revision oluşturur. İlk desired count Terraform'a, çalışma zamanındaki desired count Application Auto Scaling'e aittir. ECS service için `ignore_changes = [task_definition, desired_count]` kullan.

##### Autoscaling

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
- Queue backlog, ALB request count, HTTP latency ve PostgreSQL bağlantılarına dayalı autoscaling ile custom scaling metrics kullanma. Queue bekleme süresi, latency ve database saturation sinyallerini Grafana'da izle. Autoscaling için AWS-native CloudWatch metrikleri ve target tracking alarmları kullan; ECS cluster'da Container Insights açık tutulur.

##### Rolling deployment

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

##### Health check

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

##### Connection draining ve graceful shutdown

| Parametre                                  | Değer                |
| ------------------------------------------ | -------------------- |
| ALB `deregistration_delay.timeout_seconds` | 30s                  |
| Container `stopTimeout`                    | ECS varsayılan (30s) |
| pg-boss graceful shutdown timeout          | Mevcut 30s           |

- ALB deregistration ile yeni trafiği durdur, mevcut isteklerin tamamlanmasına süre tanı. Tüm container'larda özel `stopTimeout` verilmez, ECS varsayılan `30s` süresi kullanılır. NestJS `SIGTERM` sonrasında graceful shutdown uygular; süreler üst sınırlardır ve tamamlanamayan container zorla sonlandırılabilir. Sidecar kapanış sırası Bölüm 4.2'de belirlenir. HTTP ve job shutdown davranışını [Post-Deployment Plan](3-post-deployment.md) kapsamında doğrula.

#### Eylem Planı

- [x] **1. [Proje]** `infrastructure/environments/production/service/` içinde ECS service (`ignore_changes = [task_definition, desired_count]`, `healthCheckGracePeriodSeconds = 60`, AZ rebalancing, Circuit Breaker + automatic rollback, `Early Success Criteria = false`), Target Tracking autoscaling politikaları ve ALB Target Group (`HTTP`, `/api/health/live`, matcher `204`, `deregistration_delay = 30s`) ayarlarını tanımla (container `stopTimeout` değerleri ECS varsayılan `30s` olarak bırakılır).
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/service validate` ve `plan` çıktısında tüm tablo değerlerinin ve `ignore_changes` bloğunun doğru tanımlandığını doğrula.
    - **Yapılanlar:** `infrastructure/root.hcl` üzerinde 2+ katmanda paylaşılan ağ adlandırma sabitleri (`alb_subnet_name_prefix`, `ecs_subnet_name_prefix`, `alb_security_group_name`, `ecs_api_security_group_name`) tek kaynağa bağlandı (`foundation` ağ kaynaklarında `0` diff). `infrastructure/modules/service/data.tf` içinde `foundation` kaynakları yalnızca AWS data source'ları ile keşfedildi (`terraform_remote_state` yok). `infrastructure/modules/service/alb/` (Internal ALB, `drop_invalid_header_fields = true`, `xff_header_processing_mode = "append"`, `enable_deletion_protection = true`; Target Group `HTTP:3000`, `ip`, `/api/health/live`, `10s/5s/2/2`, matcher `204`, `deregistration_delay = 30`, stickiness kapalı; geçici internal `HTTP:80` listener) ve `infrastructure/modules/service/ecs/{service.tf,autoscaling.tf}` (`aws_ecs_service.api`: `FARGATE`, `desired_count = 2`, `ignore_changes = [task_definition, desired_count]`, `availability_zone_rebalancing = "ENABLED"`, `ECS` / `ROLLING`, `100`/`150`, Circuit Breaker `enable = true`/`rollback = true`, `health_check_grace_period_seconds = 60`, `assign_public_ip = false`, container `stopTimeout` ECS varsayılan `30s`; `aws_appautoscaling_target.api` `2`–`3` + CPU `%60` / Memory `%70` Target Tracking `60s`/`300s`) eklendi. Eksik hesap düzeyi Service-Linked Role'lar (`AWSServiceRoleForElasticLoadBalancing`, `AWSServiceRoleForApplicationAutoScaling_ECSService`) `infrastructure/modules/bootstrap/iam.tf` içine eklenip `bootstrap apply` ile kuruldu. `terraform fmt -check`, `terragrunt hcl fmt --check`, üç katman `validate`, `check-plan-guards.mjs` ve `0` secret sızıntısı doğrulandı.
    - **Kalanlar:** AWS ECS `load_balancer` ilişkisi için eklenen geçici internal `HTTP:80` listener (`alb-sg` üzerinde 0 ingress kuralı bulunduğundan dışarıdan erişilemez) Bölüm `3.5`'te `HTTPS:443` (ACM sertifikası) + CloudFront VPC Origin SG ingress kuralı ile değiştirilecektir.
- [x] **2. [AWS]** İlk `service apply` sonrasında ECS servisinde iki task'ın farklı AZ'lere yerleştiğini, ALB Target Group sağlık kontrolünün `/api/health/live` üzerinden `204` alarak target'ları `healthy` işaretlediğini kontrol et.
    - **Doğrulama:** `aws ecs describe-services` ve `aws elbv2 describe-target-health` çıktılarında hedef revision'ın aktif ve tüm task'ların `healthy` olduğunu doğrula.
    - **Yapılanlar:** Ön hazırlıkta `foundation` üzerinde Regional NAT Gateway ve güncel `HEAD` migration task (`nestjs-skeleton-production-migration:2`) ayağa kaldırıldı; sıfır durumdaki `module.rds` üzerinde Bölüm `3.2` veritabanı kurulumu (`app_migration` SSM parola yenilemesi, `01-before-migration.sql`, `\password`, migration task `exitCode = 0`, `02-after-migration.sql` ve `app_runtime`/`app_replica` `psql` izin testleri) tamamlandı. `service` saved plan + `check-plan-guards.mjs` ardından `service apply` çalıştırıldı (`16 added, 0 changed, 1 destroyed`). Canlı AWS CLI doğrulamaları: `nestjs-skeleton-production-api` `ACTIVE`, `desired=2`/`running=2`, `availabilityZoneRebalancing=ENABLED`, `ROLLING` (`100`/`150`), Circuit Breaker `enable=true`/`rollback=true`, Early Success Criteria kapalı (`bakeTimeInMinutes=0`), `healthCheckGracePeriodSeconds=60`, tek `PRIMARY` deployment `rolloutState=COMPLETED`; 2 task 2 farklı AZ'de (`eu-north-1a`, `eu-north-1c`) `RUNNING`/`HEALTHY` ve `api` container `RUNNING`/`HEALTHY`; Internal ALB (`active`, 3 AZ), Target Group (`/api/health/live` → `204`, `deregistration_delay=30`, `stickiness=false`), 2 target `healthy`, `alb-sg` `0` ingress; Application Auto Scaling (`2`–`3`, CPU `%60`, Memory `%70`, `60s`/`300s`) aktif. `service plan -detailed-exitcode` (`exit 0`, `No changes`) ve `service show -json` state hijyeni (`0` yasak secret kaynağı, `0` düz metin secret, `DATABASE_REPLICA_POOL_SIZE = 15`) doğrulandı.

---

### [ ] 3.5. Domain, ingress ve asset delivery

#### Ön Koşul

Bölüm 2.1, 2.7 ve 3.4 tamamlanmış olmalı.

#### Özet

Cloudflare DNS Only arkasında iki bağımsız CloudFront distribution (`nestjs-skeleton.ersinkaraer.com` → VPC Origin → internal ALB HTTPS → NestJS HTTP; `nestjs-skeleton-assets.ersinkaraer.com` → OAC → private S3) ve ilgili ACM sertifikaları yapılandırılır.

#### Amaç

Uçtan uca HTTPS/HSTS sonlandırma, origin bypass engelleme, gerçek client IP'nin korunması ve S3 asset'lerinin uygulama `Cache-Control` politikasına uyarak güvenli sunulması.

#### Kazanım

Tekil CDN/ingress mimarisi, VPC Origin ile internete kapalı ALB koruması ve OAC ile internete kapalı S3 asset dağıtımı.

#### Teknik Kararlar

| Hostname                                 | Origin / erişim                                                      |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `nestjs-skeleton.ersinkaraer.com`        | CloudFront VPC Origin → internal ALB (HTTPS) → NestJS (private HTTP) |
| `nestjs-skeleton-assets.ersinkaraer.com` | CloudFront OAC → private S3 asset bucket                             |

- Cloudflare DNS Only ve iki bağımsız CloudFront distribution kullan. DNS ve ACM DNS validation kayıtlarını Terraform yönetir; otomatik sertifika yenilemesi için validation kayıtlarını koru. Viewer sertifikaları `us-east-1`, API origin sertifikası `eu-north-1`; viewer TLS policy `TLSv1.2_2025`, HTTPS zorunlu, HSTS ve Shield Standard.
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
- [Issue #19](https://github.com/ersinware/nestjs-skeleton/issues/19) kapsamındaki erişim, upload, conditional write, cache ve lifecycle sözleşmelerini gerçek AWS üzerinde [Post-Deployment Plan](3-post-deployment.md) kapsamında doğrula.

#### Eylem Planı

- [ ] **1. [Proje]** `infrastructure/environments/production/service/` içinde `us-east-1` viewer ACM sertifikalarını, `eu-north-1` ALB origin ACM sertifikasını, Cloudflare DNS Only + ACM DNS validation kayıtlarını, CloudFront VPC Origin + internal ALB + API/Asset distribution'larını, S3 OAC bucket policy'sini ve `TRUST_PROXY` ALB/CloudFront CIDR yapılandırmasını tanımla.
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/service validate` ve `plan` çıktısında TLS policy `TLSv1.2_2025`, `CachingDisabled`/`AllViewer` (API) ve TTL `0/0/31536000` (Assets) ayarlarının tabloyla eşleştiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Cloudflare]** Terraform Cloudflare provider'ının DNS Only ve ACM validation kayıtlarını yönetebilmesi için kapsamı sınırlandırılmış Cloudflare API token'ını hazırla (proxy / orange-cloud kapalı, DNS Only).
    - **Doğrulama:** `nestjs-skeleton.ersinkaraer.com`, `nestjs-skeleton-assets.ersinkaraer.com` ve ACM CNAME kayıtlarının Cloudflare'de `DNS Only` (proxied: false) olarak oluştuğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** `service apply` sonrasında ACM sertifikalarının `ISSUED` durumuna geçtiğini, CloudFront distribution'larının `Deployed` olduğunu ve internal ALB'ye doğrudan dış erişim olmadığını kontrol et.
    - **Doğrulama:** `https://nestjs-skeleton.ersinkaraer.com/api/health/live` adresinin `204` döndürdüğünü ve asset dağıtımının OAC üzerinden çalıştığını doğrula (gerçek client IP / sahte XFF ve #19 testleri [Post-Deployment Plan](3-post-deployment.md) kapsamındadır).
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 4. CI/CD ve observability

### [ ] 4.1. CI/CD configuration

#### Ön Koşul

Bölüm 1.3 (GitHub Environment, OIDC, SHA pin) ve Bölüm 2.3 (plan JSON kontrolü) tamamlanmış olmalı.

#### Özet

Mevcut CI korunarak infrastructure ve application deployment workflow'ları eklenir; tüm mutating production akışları `production` concurrency grubunda sıraya alınır ve Drizzle schema değişiklikleri için expand/contract kuralı belgelenir.

#### Amaç

Eşzamanlı production deploy yarışlarını önlemek, docs-only değişikliklerde gereksiz release tetiklememek ve şema değişikliklerini zero-downtime rolling deployment ile uyumlu tutmak.

#### Kazanım

Güvenli, concurrency kilitli, yalnızca başarılı `main` CI sonrası çalışan otomatik deployment ve rollback uyumlu migration süreci.

#### Teknik Kararlar

| Tetikleyici                            | CI              | Deployment                                                                                  |
| -------------------------------------- | --------------- | ------------------------------------------------------------------------------------------- |
| `development` push                     | Path eşleşirse  | Hayır                                                                                       |
| `main` push                            | Path eşleşirse  | İlk yayın tamamlandıktan sonra başarılı CI ve release kapsamındaki değişikliklerle otomatik |
| `development` veya `main` hedefli PR   | Path eşleşirse  | Hayır                                                                                       |
| Herhangi bir branch üzerinde manuel CI | Evet            | Hayır                                                                                       |
| `main` üzerinde manuel deployment      | Başarılı olmalı | İlk API yayını veya normal production deploy                                                |
| Diğer push ve PR hedefleri             | Hayır           | Hayır                                                                                       |

- Mevcut CI ve branch stratejisini koru; yeni CI/test pipeline oluşturma. Infrastructure ve application workflow’larını ayır. İlk production deployment'ını Bölüm 5'e göre tamamladıktan sonra release kapsamındaki bir `main` push'u, aynı commit için CI başarılı olduğunda otomatik production deployment başlatır. Normal release'ler için merge sonrası ek manuel onay yoktur.
- Çalışma branch'i → PR → `development` → production image ile lokal doğrulama → PR → `main`. Korunan branch'lere yalnızca PR ile merge edilir. CI sonuçlarını merge yetkisine sahip kişi değerlendirir. Mevcut `npm run audit` (`audit-ci`) CI ve pre-push kontrolünü koru.
- Native branch/path filtrelerini ve Terraform plan/apply mekanizmasını kullan; docs-only değişiklikler release tetiklemez. Özel değişiklik tespit veya latest-wins kodu geliştirme.
- `terraform fmt -check`, `terragrunt hcl fmt --check`, `terragrunt validate`; başarılı CI sonrası saved plan → Bölüm 2.3'teki plan kontrolü → otomatik apply. Yalnız değişen kaynakları güncelle. Scheduled drift detection/remediation workflow oluşturma.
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

#### Eylem Planı

- [ ] **1. [Proje]** `.github/workflows/` altında infrastructure ve application deployment workflow'larını oluştur: `main` CI başarısı şartı, `production` Environment, OIDC kimlik doğrulaması, `production` concurrency grubu (`cancel-in-progress: false`, `queue: max`), native path filtreleri, `terraform fmt -check` / `terragrunt hcl fmt --check` / `terragrunt validate`, saved plan + Bölüm 2.3 delete kontrolü, Migration `RunTask` / `tasks-stopped` beklemesi ve tam commit SHA action pin'leme kurallarını uygula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Proje]** `agent/data-and-state.md` dosyasına Drizzle expand/contract geliştirme kuralını ekle.
    - **Doğrulama:** Workflow dosyalarında `concurrency.group: production` ve `cancel-in-progress: false` tanımlandığını, docs-only değişikliklerin release tetiklemediğini ve tüm `uses:` satırlarının SHA pin'li olduğunu doğrula. `agent/data-and-state.md` içinde expand/contract kuralının yer aldığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [GitHub]** Workflow değişiklikleri `main`'e merge edildikten sonra Actions sekmesinden workflow'ların tetikleyici ve Environment kurallarına uygun göründüğünü kontrol et.
    - **Doğrulama:** `development` ve PR tetiklemelerinde deployment workflow'unun çalışmadığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

### [ ] 4.2. Telemetry configuration

#### Ön Koşul

Bölüm 2.2 (SSM) ve Bölüm 3.3 (ECS task template) tamamlanmış olmalı.

#### Özet

Mevcut Grafana Cloud stack'i ve Sentry korunarak; NestJS (`src/tracing.ts`) → OpenTelemetry Collector (`127.0.0.1:4318`) ve `awsfirelens` → Fluent Bit (`docker/fluent-bit/firelens.conf`) üzerinden persistent disk buffer'lı telemetry/log gönderimi ile CloudWatch Metric Scrape yapılandırılır.

#### Amaç

Harici Grafana Cloud kesintilerinde container çökmesi veya task replacement tetiklemeden yerel disk buffering ile telemetry dayanıklılığı sağlamak ve ayrı yetkili token'larla en az ayrıcalık ilkesini korumak.

#### Kazanım

Sınırlı token'larla izole telemetry hattı, tekrarlayan/çift loglama olmadan çalışan FireLens log yönlendirmesi ve Grafana Cloud üzerinde AWS + uygulama gözlemlenebilirliği.

#### Teknik Kararlar

- Mevcut Grafana Cloud stack, plan (free-tier hedefi), retention, sampling ve diğer configuration değerlerini koru; yeni stack oluşturma. Sentry mevcut exception tracking için kalır. CloudWatch Logs ve CloudWatch dashboard yok; gerekli AWS-native metrikler, autoscaling alarmları ve ECS Container Insights istisnadır.

##### Erişim ve gönderim

| Container               | Access Policy scope             |
| ----------------------- | ------------------------------- |
| OpenTelemetry Collector | `metrics:write`, `traces:write` |
| Fluent Bit              | `logs:write`                    |

- Production için ayrı Grafana Cloud Access Policy token'larını ilgili stack ile sınırlandır; SSM `SecureString` üzerinden yalnız ilgili container'a aktar. Okuma veya configuration yönetim yetkisi verme; one-off Fluent Bit aynı log token'ını kullanır. Email provider, sender domain/DNS, email bağlantıları ve Sentry ayarlarında yeni değişiklik yoktur.
- NestJS ve Collector stdout/stderr logları ECS `awsfirelens` üzerinden aynı task içindeki Fluent Bit'e aktarılır. Loki output'u `docker/fluent-bit/firelens.conf` dosyasından yükle. `Flush` varsayılan 1s olarak kalır.
- NestJS metrics ve traces, aynı task içindeki Collector'a OTLP/HTTP ile push edilir. `src/tracing.ts` içindeki `exportIntervalMillis: 15000` override'ını kaldır; SDK varsayılan metrics export interval (60s) ve trace batch schedule delay (5s) kullanılır.
- Collector'dan Grafana'ya gönderim için exporter-level batching kullan; destekleyen sürümde etkinleştir, varsayılan batch parametrelerini değiştirme (flush timeout 200ms). Ayrı batch processor ile çift batching yapma. 200ms, veriler hazır olduğunda toplu gönderim için bekleme süresidir; periyodik metrics üretim aralığı veya teslimat garantisi değildir.
- Belirtilmeyen performans ve dayanıklılık parametrelerini varsayılan bırak. Seçilen image sürümündeki varsayılan ve parametre desteğini doğrula.
- Collector container'ında `OTEL_COLLECTOR_LISTEN_ADDRESS=127.0.0.1:4318` ayarla. Aynı task içindeki NestJS OTLP/HTTP receiver'a bu adresten erişir. Duplicate ingestion yok; `otelSDK.shutdown()` çağrısını koru ve uygulama kapanışıyla koordine et. Ortak forwarding politikasını `agent/observability.md` içinde belgele; lokal/CI için production tuning zorunlu değildir.

##### OpenTelemetry Collector

| Parametre                                  | Karar                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `sending_queue.storage`                    | `file_storage` (task-local ephemeral disk)                                   |
| `file_storage.max_size`                    | 268435456 byte (256 MiB / bbolt dosyası)                                     |
| `sending_queue.num_consumers`              | 2                                                                            |
| `queue_size`, `sizer`, `block_on_overflow` | Varsayılan (1000 request, `requests`, `false`; seçilen sürümle doğrula)      |
| `file_storage.fsync`                       | Varsayılan; özel override yok                                                |
| `retry_on_failure`                         | Enabled; `initial_interval: 1s`, `max_interval: 30s`, `max_elapsed_time: 0s` |

- Metrics ve traces için ayrı persistent exporter queue dosyaları kullan; nominal dosya bütçesi toplam 512 MiB. Disk dosya limiti queue'daki kullanılabilir veri kapasitesiyle birebir aynı değildir. Queue veya dosya limiti dolduğunda yeni telemetry reddedilebilir. Bölüm 3.3'teki `GOMEMLIMIT`, memory limiter ve 256 MiB hard memory limit korunur.

##### Fluent Bit / FireLens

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

- ARM64 log-router image'ını `docker/fluent-bit/` context'iyle build et. ECS container tanımında `firelensConfiguration.type: fluentbit` ve `user: "10002:10002"` belirt. Fargate üzerinde ECS'nin socket dizinini bu UID'ye verdiğini doğrula. Log driver için `awsfirelens` kullan ve Loki output'unu driver options üzerinden ikinci kez tanımlama.
- Log router'a `GRAFANA_CLOUD_LOKI_HOST` (yalnız hostname), `GRAFANA_CLOUD_LOKI_INSTANCE_ID`, `OTEL_SERVICE_NAME` ve `DEPLOYMENT_ENVIRONMENT_NAME` değerlerini runtime'da ver. `GRAFANA_CLOUD_LOKI_TOKEN` değerini SSM SecureString üzerinden yalnız log router'a aktar. Service ve environment değerlerini uygulamanın OpenTelemetry resource değerleriyle eşleştir.
- Production'da Fluent Bit'i deployment ana config'iyle başlat. Ana config, ECS'nin `/var/run/fluent.sock` socket'i için tek bir `forward` input tanımlar ve Loki filtresi/output'unu içeren `/fluent-bit/etc/firelens.conf` dosyasını include eder. Bu modda ECS'nin ürettiği `/fluent-bit/etc/fluent-bit.conf` dosyasını yükleme. Task definition'da sadece `command` ile config yolunu seç; parser dosyasını yükleyen image entrypoint'ini koru. [AWS FireLens input ayarları](https://aws.amazon.com/blogs/containers/how-to-set-fluentd-and-fluent-bit-input-parameters-in-firelens/)
- Filesystem buffering'in FireLens tarafından kullanılan gerçek input üzerinde etkin olduğunu doğrula; çakışan input oluşturma. Fluent Bit disk kuyruğu dolduğunda en eski chunk'lar atılabilir. `Flush`, backlog memory limit, workers ve diğer ayarlar varsayılan kalır. 8 chunk limiti toplam RAM tüketimi için kesin bir hard limit değildir; 256 MiB container limitiyle uyumluluğunu doğrula.
- Loki output için eklentinin hata sınıflandırmasını kullan. HTTP 401 ve 403, eklentinin yerleşik retry akışında kalır. Deployment sırasında `logs:write` yetkili token ile Grafana Cloud'a log gönderimini doğrula. [Fluent Bit Loki kaynak kodu](https://github.com/fluent/fluent-bit/blob/v5.1.4/plugins/out_loki/loki.c#L1868-L1924)
- NestJS ve Collector `awsfirelens` log driver ayarlarında `mode`, `log-driver-buffer-limit` ve `max-buffer-size` override etme; geçerli ECS varsayılanlarını kullan (non-blocking, 1048576 kayıt, 10 MiB). Varsayılan mod için account-level ayarı kontrol et. RAM buffer dolduğunda log kaybı mümkündür. Fluent Bit disk buffering, Grafana kesintileri sırasında ana koruma mekanizmasıdır.
- Collector ve Fluent Bit için nominal toplam disk buffer bütçesi yaklaşık 1 GiB'dir; queue formatı, metadata, dosya işlemleri, image katmanları ve diğer task dosyaları ortak disk alanını paylaşır. Bu sayı kesin toplam fiziksel disk tüketim sınırı veya kesinti toleransı değildir.

##### Container yaşam döngüsü ve one-off task'lar

- Sürekli çalışan ECS service'te NestJS, Collector ve Fluent Bit `essential: true` (varsayılan); container restart policy disabled (varsayılan). `restartAttemptPeriod` yapılandırma. Herhangi bir essential container durursa ECS task kapanır ve service yeni task başlatır. Grafana'nın erişilebilirliğini container health check şartı yapma; harici telemetry kesintisi tek başına task replacement tetiklememeli.
- Native ECS dependency mekanizmasıyla Fluent Bit → Collector → NestJS startup sırası ve ters shutdown sırası sağlanır. Tüm container'larda özel `stopTimeout` tanımlanmaz (ECS varsayılan `30s` korunur); Fluent Bit `Grace: 20s` ve `storage.backlog.flush_on_shutdown: on` kullanır. Native best-effort kapanış kullan; tüm persistent backlog'un teslim edilmesini garanti etme.
- Migration task'ında tek sidecar olarak aynı Fluent Bit log-router configuration/image ile Grafana Loki'ye log gönder. Migration container'ı essential, log router non-essential olur ve native shutdown ordering ile kapanır. Bölüm 3.2'deki 0,5 vCPU / 1024 MiB task bütçesini log driver dahil doğrula.
- Fluent Bit diagnostic loglarını recursive logging oluşturmadan desteklenen native yöntemle ilet; seçilen image desteğini doğrula. Ayrı internal metrics pipeline veya monitoring endpoint'i kurma.
- Retry edilebilir hatalarda exponential backoff ve jitter ile sınırsız retry; non-retryable hatalarda normal hata davranışı. Farklı jitter algoritmaları ve sunucu retry talimatları nedeniyle bileşenlerin gerçek bekleme süreleri eşit olmayabilir. Bu politika SDK veya business retry davranışını değiştirmez. Kuyruk dolması, kalıcı hata veya task kaldırılması halinde gönderilmemiş telemetry kaybı kabul edilir. Task-local disk task değişiminden sonra kalıcı değildir; EFS, S3 telemetry arşivi, harici durable queue veya custom retry/shutdown mekanizması oluşturma.

##### AWS metric collection

- AWS servis metriklerini Grafana Cloud CloudWatch Metric Scrape ile al; desteklenen servislerde 2 dakika, diğerlerinde desteklenen aralık. IAM AssumeRole + External ID ile scoped read-only erişim sağla. Agent, Lambda, Firehose veya Metric Streams oluşturma. ECS autoscaling'in AWS-native 1 dakikalık metrikleri değişmez.
- Sidecar internal metrics collection yapma; Fluent Bit HTTP monitoring server veya bu amaçla Collector Prometheus receiver ekleme. Queue saturation ve dropped telemetry için otomatik metric alarmı garantisi yoktur. Dashboard, Grafana alert configuration ve 60 saniyelik public HTTPS Synthetic Monitoring [Post-Deployment Plan](3-post-deployment.md)'a aittir.
- **Teknik referanslar:** [Collector exporter helper](https://github.com/open-telemetry/opentelemetry-collector/blob/main/exporter/exporterhelper/README.md), [Collector file storage](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/extension/storage/filestorage), [Fluent Bit service settings](https://docs.fluentbit.io/manual/administration/configuring-fluent-bit/yaml/service-section), [Fluent Bit buffering](https://docs.fluentbit.io/manual/administration/buffering-and-storage), [ECS FireLens buffer](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/firelens-docker-buffer-limit.html), [Grafana AWS metrics scrape](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-infrastructure/monitor-cloud-provider/aws/cloudwatch-metrics/).

#### Eylem Planı

- [ ] **1. [Proje]** `src/tracing.ts` içindeki `exportIntervalMillis: 15000` override'ını kaldır; `otelSDK.shutdown()` kapanış koordinasyonunu koru.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Proje]** `docker/otel-collector/config.yml` (ve/veya production config'i) ile `docker/fluent-bit/` ana config + `firelens.conf` yapılandırmalarını yukarıdaki tablolara uygun şekilde (`file_storage` 256 MiB×2, exporter batching, `filesystem` buffering 512M, `max_chunks_up: 8`, `Retry_Limit: no_limits`, `Grace: 20s`, `storage.backlog.flush_on_shutdown: on`) güncelle.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [Proje]** `infrastructure/` içinde ECS task definition startup/shutdown bağımlılıklarını (`Fluent Bit → Collector → NestJS`; tüm container'larda ECS varsayılan `stopTimeout: 30s`), `user: "10002:10002"`, `OTEL_COLLECTOR_LISTEN_ADDRESS=127.0.0.1:4318`, Loki/OTel SSM secret enjeksiyonunu ve Grafana CloudWatch Metric Scrape için scoped IAM AssumeRole + External ID rolünü tanımla.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [Proje]** `agent/observability.md` dosyasında ortak telemetry forwarding politikasını belgele.
    - **Doğrulama:** `src/tracing.ts` testlerinin geçtiğini ve 15s override'ın kalktığını doğrula. Collector ve Fluent Bit config dosyalarında seçilen image sürümleriyle tüm parametre adlarının uyumlu olduğunu ve çift batching / çakışan input olmadığını doğrula. `agent/observability.md` içinde forwarding politikasının belgelendiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **5. [Grafana Cloud]** Production için iki ayrı scoped Access Policy token'ı oluştur: Collector (`metrics:write`, `traces:write`) ve Fluent Bit (`logs:write`); okuma/yönetim yetkisi verme. Ardından eksik olan Loki SSM parametrelerini (`/nestjs-skeleton/production/observability/loki-host` [`String`], `loki-instance-id` [`String`], `loki-token` [`SecureString`]) SSM Parameter Store'a ekle ve mevcut `observability/otlp-headers` değerini production Collector token'ıyla güncelle (`--overwrite`).
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **6. [Grafana Cloud]** Grafana Cloud CloudWatch Metric Scrape entegrasyonunu AWS IAM AssumeRole + External ID ile yapılandır (desteklenen servislerde 2 dakika).
    - **Doğrulama:** Token'ların yalnızca hedeflenen stack ve write scope'larıyla sınırlı olduğunu doğrula. Deployment sonrası Grafana Cloud'da metrics, traces, logs ve AWS CloudWatch metriklerinin aktığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **7. [AWS]** ECS account-level varsayılan log driver ayarlarının non-blocking / varsayılan değerlerle çelişmediğini kontrol et; Fargate üzerinde Fluent Bit `10002:10002` socket dizini izinlerini ve `logs:write` token'ıyla Grafana Cloud'a ilk log gönderimini doğrula.
    - **Doğrulama:** Migration ve API task loglarının recursive logging olmadan Grafana Loki'ye düştüğünü doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 5. İlk deployment

### [ ] 5.1. İlk kurulum ve ilk API yayını

#### Ön Koşul

Bölüm 1–4 kapsamındaki tüm proje ve dış kaynak hazırlıkları tamamlanmış, CI'ı geçen ilk `main` commit'i hazır olmalı.

#### Özet

Operatör lokal ortamdan `bootstrap` ve `foundation` Terraform state'lerini uygular, CloudShell üzerinden veritabanı rollerini/parolalarını hazırlar, ECS konsolundan ilk Migration task'ını çalıştırır, grant'leri uygular ve GitHub Actions manuel ilk yayın moduyla `service` state'ini + ilk API yayınını başlatır.

#### Amaç

İlk veritabanı şema/rol kurulumunu güvenli bir el sıkışma sırasıyla tamamlamak ve sonraki otomatik `main` release'lerinin temelini atmak.

#### Kazanım

Çalışan production altyapısı, doğrulanmış veritabanı izolasyonu ve sonraki commit'ler için tam otomatik CD hattı.

#### Teknik Kararlar

- Bölüm 2–4 geliştirme ve doğrulama sürecinde oluşturulmuş tüm AWS kaynaklarını, Terraform state'lerini (`service`, `foundation`, `bootstrap`) ve SSM parametrelerini ilk yayın öncesinde sıfırlamak için Adım 0'daki kontrollü **Tam Sıfırlama (Clean-Slate Teardown)** ön adımı uygulanır _(bu istisnai sıfırlama ilk kurulum doğrulaması içindir; normal operasyonel teardown `bootstrap` state'ini kapsamaz)_.
- İlk kurulum sırası: `bootstrap` (local state → `init -migrate-state`) → `foundation` (ağ, RDS, SSM URL'leri, ECR, migration + Fluent Bit build/push, ilk Migration task revision) → harici SSM parametreleri → CloudShell `01-before-migration.sql` + `\password` → ECS konsolunda ilk Migration task (`exit code 0`) → CloudShell `02-after-migration.sql` → GitHub Actions `main` manuel ilk yayın modu → API + Collector imajları + `service apply`.
- İlk yayın modu sonraki deploy'larda migration atlamak için kullanılamaz.

#### Eylem Planı

- [ ] **0. [Lokal / AWS] Tam Sıfırlama (Clean-Slate Teardown) — Ön Adım:** Bölüm 2–4 geliştirme/doğrulama sürecinde oluşturulmuş tüm AWS kaynaklarını, Terraform state'lerini (`service`, `foundation`, `bootstrap` dahil) ve SSM parametrelerini kontrollü şekilde sıfırlayarak Adım 1'den itibaren gerçek bir sıfırdan kurulum doğrulaması hazırla.
    - **Ters sırada silme:** İşlemi kesinlikle `service` → `foundation` → `bootstrap` → SSM parametreleri sırasıyla yürüt _(SSM parametreleri en son silinir; `foundation destroy` sırasında `ephemeral.aws_ssm_parameter` referansı hâlâ okunabilir olmalıdır)_.
    - **Silme öncesi kaldırılması/boşaltılması gereken koruma kilitleri:**
        - **`service` S3 asset bucket:** Bucket `versioning` etkin olduğundan `service destroy` öncesinde tüm object versiyonları ve delete marker'lar boşaltılır; ardından `terragrunt --working-dir infrastructure/environments/production/service destroy` çalıştırılır.
        - **RDS (`nestjs-skeleton-production-postgres`):** `deletion_protection = true` kilidi kaldırılır (`modify-db-cluster --no-deletion-protection --apply-immediately` veya geçici konfigürasyon ile). `skip_final_snapshot = false` ayarı için **final snapshot kararı** verilir: geliştirme/doğrulama verisi korunmayacaksa ya destroy öncesi geçici olarak `skip_final_snapshot = true` seçilir ya da oluşan `nestjs-skeleton-production-postgres-final-snapshot` destroy sonrası ayrıca silinir (maliyet ve yeniden kurulumda isim çakışmasını önlemek için).
        - **ECR (`nestjs-skeleton-production-release`):** `force_delete = false` olduğundan `foundation destroy` öncesinde repodaki tüm container imajları (`aws ecr batch-delete-image`) silinir.
        - **CloudTrail S3 bucket:** `force_destroy = false` olduğundan önce CloudTrail logging durdurulur (veya trail hedef alınarak silinir) ve bucket'taki tüm log nesneleri boşaltılır; ardından `terragrunt --working-dir infrastructure/environments/production/foundation destroy` çalıştırılır.
        - **`bootstrap` `tfstate` S3 bucket (`nestjs-skeleton-production-tfstate-<account_id>`):** `force_destroy = false` ve `versioning = Enabled` olduğundan, ayrıca `bootstrap` kendi state'ini bu bucket'ta tuttuğundan: önce `bootstrap` state'i geçici olarak local backend'e çekilir, ardından bucket'taki tüm state dosyaları (`service/`, `foundation/`, `bootstrap/`), `.tflock` dosyaları, noncurrent object versiyonları ve delete marker'lar (`list-object-versions` → `delete-objects`) tamamen temizlenir; sonrasında `bootstrap` destroy edilir ve oluşan geçici lokal `terraform.tfstate*` dosyaları silinir.
        - **SSM Parameter Store:** Terraform state'i dışında yönetilen `/nestjs-skeleton/production/` prefix'i altındaki tüm parametreler (`db/*`, `app/*`, `observability/*`) AWS CLI ile silinir.
    - **Yeniden kurulum gereklilikleri (Adım 1 öncesi/sırası):**
        - `tfstate` S3 bucket'ı silindiği için `bootstrap` yeniden kurulumu doğrudan remote S3 backend ile başlatılamaz; Bölüm 1.2'deki gibi önce **local state → `apply` → `init -migrate-state`** akışıyla S3 backend'e (`bootstrap/terraform.tfstate`) taşınır ve lokal `terraform.tfstate*` dosyaları temizlenir.
        - `provision-ssm-secrets.mjs` yalnızca dahili DB ve uygulama secret'larını (`db/*`, `app/hashing-key`, `app/jwt-*`) üretir; **üretmediği harici SSM parametreleri** (`app/email-api-key`, `app/sentry-dsn`, `observability/otlp-*`, `observability/loki-*`) `Standard` tier ve `aws/ssm` KMS key ile SSM Parameter Store'a tekrar girilmelidir.
    - **Doğrulama:** `service`, `foundation` ve `bootstrap` kaynaklarının tamamen kaldırıldığını, `nestjs-skeleton-production-*` RDS/Valkey/ECR/S3/VPC kaynakları ile `/nestjs-skeleton/production/` altındaki SSM parametrelerinin AWS'de kalmadığını ve silme için yapılmış geçici konfigürasyon/backend değişikliklerinin çalışma ağacından geri alındığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

- [ ] **1. [Lokal]** CI’ı geçen ilk `main` commit’inin temiz checkout’undan çalış. AWS IAM Identity Center (veya Free Plan'da `aws login`) kurulum profilini seç (`export AWS_PROFILE=<profil>`). Lokal AWS CLI, Terraform, Terragrunt ve Linux ARM64 imaj üretebilen Docker Buildx gerekir. Adım 0'da tam sıfırlama yapıldıysa `bootstrap` için önce `local state → init -migrate-state` akışını uygula ve `provision-ssm-secrets.mjs` dışında kalan harici SSM parametrelerini (`app/email-api-key`, `app/sentry-dsn`, `observability/otlp-*`, `observability/loki-*`) tekrar gir. Repository kökünden planlanan Terragrunt giriş noktalarını çalıştır:

    ```sh
    terragrunt --working-dir infrastructure/environments/production/bootstrap init
    terragrunt --working-dir infrastructure/environments/production/bootstrap apply
    terragrunt --working-dir infrastructure/environments/production/foundation init
    terragrunt --working-dir infrastructure/environments/production/foundation apply
    ```

    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

- [ ] **2. [Lokal]** `foundation apply` sırasında Terraform'un çağırdığı lokal build adımı aynı AWS profiliyle ECR'a giriş yapar; root Dockerfile `migration` target'ını ve `docker/fluent-bit/` context'ini `linux/arm64` için build edip ECR'a push eder ve iki digest ile ilk Migration task revision'ını kaydeder. İlk revision aynı SHA'ya bağlı kalır.
    - **Doğrulama:** `bootstrap` state'inin S3 backend'de olduğunu (`terragrunt --working-dir infrastructure/environments/production/bootstrap state list`) ve `foundation apply` çıktısının hatasız tamamlandığını doğrula. ECR'da `migration-<sha>` ve Fluent Bit imajlarının digest'leriyle oluştuğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** **CloudShell VPC'de:** `psql` ile RDS writer'a yönetici olarak bağlan. [01-before-migration.sql](postgresql/01-before-migration.sql) içeriğini çalıştır ve rollere SSM’deki bağlantı parolalarını `\password` ile ata.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [AWS]** **ECS Konsolunda:** **Task definitions → Migration revision → Run task** ile ilk task'ı production cluster, private subnet ve Migration security group ile başlat. Container `npm run db:migrate:init` çalıştırır. Task durduğunda Migration container'ının exit code'u `0` olmalı.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **5. [AWS]** **CloudShell VPC'de:** Aynı writer üzerinde [02-after-migration.sql](postgresql/02-after-migration.sql) içeriğini çalıştır. Runtime rolünün writer erişimini ve replica rolünün reader üzerindeki izinlerini doğrula. [PostgreSQL operatör adımları](postgresql/README.md)
    - **Doğrulama:** ECS Migration task'ının `STOPPED` durumunda ve `exitCode: 0` ile sonlandığını doğrula. `app_runtime` ve `app_replica` rollerinin ilgili endpoint'lerden beklenen tablo/okuma/yazma erişimlerine sahip olduğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **6. [GitHub]** **GitHub Actions'ta:** **Deployment → Run workflow** üzerinden `main` için ilk yayın modunu seç. Bu seçim SQL işlemlerinin tamamlandığını bildirir. Workflow, ilk başarılı production yayını henüz yokken bu modu kabul eder.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **7. [GitHub]** CI’ı geçen workflow commit’i ile çalıştırılan ECS task revision’ındaki migration imajının commit’i eşleşmeli ve o task başarıyla bitmiş olmalı. Eşleşme veya başarı doğrulanamıyorsa yayını durdur.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **8. [GitHub]** GitHub Actions ilk API yayınını yapar: manuel migration sonucunu kullanır, aynı commit'in Fluent Bit digest'ini alır, API (`production` target) ve Collector imajlarını yayınlar, `service` state'ini uygular, API'yi mevcut RDS'e bağlar ve ECS revision ile ALB sağlığını doğrular.
    - **Doğrulama:** GitHub `production` Environment altında ilk başarılı deployment kaydının oluştuğunu ve `https://nestjs-skeleton.ersinkaraer.com/api/health/live` adresinin `204` döndürdüğünü doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

### [ ] 5.2. Sonraki release'ler

#### Ön Koşul

Bölüm 5.1 (ilk API yayını) başarıyla tamamlanmış olmalı.

#### Özet

İlk yayın sonrası her release kapsamındaki `main` push'u (CI başarılı olduğunda) otomatik migration + API güncellemesi akışıyla yürütülür.

#### Amaç

Tekrarlanabilir, insan hatasından arındırılmış ve başarısızlık anında otomatik geri dönebilen release döngüsü sağlamak.

#### Kazanım

Tam otomatik CD hattı, her release'de çalışan idempotent migration adımı ve Circuit Breaker destekli güvenli rollout.

#### Teknik Kararlar

- Başarılı `main` CI sonrasında production deploy tetiklendiğinde GitHub Actions, ortak production concurrency grubu içinde o commit’in mevcut ECR digest’lerini kullanır ve yalnızca eksik imajları yayınlar. Gerekli altyapı değişikliklerini uygular ve release’in Migration task revision’ını kaydeder.
- **Her production deploy’da** workflow ECS üzerinden `npm run db:migrate:init` çalıştırır. Migration path filtresi veya Git diff kontrolü ekleme. Drizzle kayıtlı geçmişe göre bekleyen migration’ları uygular. Ardından pg-boss migrate ve queue provisioning çalışır. İmajın ECR’da mevcut olması bu adımı atlatmaz. CI/E2E yalnızca geçici PostgreSQL servisini kullanır.
- Migration container’ı exit code `0` verince workflow API servisini yeni revision’a geçirir ve ECS/ALB sağlığını doğrular. Yeni nesneler ayrıca yönetici grant’i gerektiriyorsa release’i o noktada beklet; operatör CloudShell’de writer üzerinde grant’i uygulayıp doğruladıktan sonra aynı release’in API yayını devam eder.
- Terraform veya migration hatasında pipeline'ı durdur; otomatik tersine apply veya database downgrade yapma. ECS Circuit Breaker önceki başarılı revision'a otomatik döner. Uygulama rollback için önceki uyumlu revision/digest kullanılabilir; ilk release başarısızsa trafik açılmaz.
- Özel smoke test, smoke-test rollback veya release kayıt altyapısı oluşturma. AWS ECS/ALB health check, Circuit Breaker ve hedef revision doğrulamasını kullan; release geçmişi GitHub Actions, ECS ve ECR'nin mevcut kayıtlarında tutulur.
- Production trafiği açılmadan Bölüm 1'deki nihai maliyet, Bölüm 2'deki engine/storage kombinasyonları, Bölüm 3'teki task definition, pool/connection kapasitesi ve health kontrolleri, Bölüm 4'teki telemetry configuration uyumluluğu doğrulanmış olmalı. Sayısal limitler başlangıç kapasitesidir, OOM olmayacağı garantisi değildir.

#### Eylem Planı

- [ ] **1. [GitHub]** İlk deployment sonrası release kapsamındaki bir `main` push'unda workflow'un otomatik tetiklendiğini, Migration task'ının çalıştığını ve API servisinin yeni revision'a geçtiğini izle.
    - **Doğrulama:** GitHub Actions workflow run'ının `production` concurrency grubunda başarıyla tamamlandığını, Migration task'ının `exitCode: 0` verdiğini ve yeni ECS revision'ının ALB üzerinde sağlıklı olduğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [AWS]** Yeni şema nesnesi eklenen release'lerde gerekiyorsa CloudShell VPC üzerinden yönetici grant SQL'ini uygula.
    - **Doğrulama:** `app_runtime` ve `app_replica` rollerinin yeni nesnelere beklenen erişime sahip olduğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## Tamamlanma Kriterleri

- Terraform state ve altyapı yönetilebilir; yalnız `main` release alır. Operatörün rol kurulumu, migration, API bağlantı yetkileri, hedef ECS revision ve native deployment kontrolleri başarılı; HTTPS ingress, temel güvenlik ve telemetry forwarding etkin.
- Kapsamlı canlı ortam CPU/RAM, startup, migration, worker/pool saturation, telemetry kesintisi, HTTP/job shutdown, restore/failover/reconnect, storage ([#19](https://github.com/ersinware/nestjs-skeleton/issues/19)) ve güvenlik doğrulamaları [Post-Deployment Plan](3-post-deployment.md) kapsamında yapılır. Lokal doğrulama gerçek AWS davranışlarının tamamını kapsamaz.
- Test ve doğrulamalar tamamlandığında ücretli kaynaklar kredi sınırı içinde kontrollü kaldırılabilmeli; gerekli verilerin yedeği doğrulanmalı ve bootstrap state korunmalı.
