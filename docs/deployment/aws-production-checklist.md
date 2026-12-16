# AWS Production Deployment & Platform Checklist

**Kapsam:** Sıfırdan yeni bir projeyi AWS üzerinde production'a alırken DevOps, Platform Mühendisliği, Güvenlik ve Yönetim (FinOps / Operasyon) perspektifinden uyulması gereken temel kurallar ve kontrol listesi.

**Kullanım:** Proje bağımsız, tekrar kullanılabilir referans kontrol listesidir. Proje-özel mimari kararları, kaynak boyutlarını veya ortam yürütme durumunu içermez; yeni bir AWS ortamı kurarken veya mevcut bir kurulumu denetlerken baştan sona kontrol edilmelidir.

---

## 1. Hesap, Kimlik ve Erişim (Account, IAM & Identity)

- [ ] **Root hesabı kilitle:** Root kullanıcıya mutlaka MFA ekle, root access key oluşturma (`AccountAccessKeysPresent: 0`) ve günlük işlerde root kullanma. _(Root ele geçirilirse hesap üzerindeki tüm kontroller ve güvenlik sınırları anlamsızlaşır.)_
- [ ] **Kalıcı IAM access key kullanma:** Geliştirici bilgisayarlarında veya CI/CD sistemlerinde uzun ömürlü `AKIA...` anahtarları yerine geçici kimlikler kullan: lokalde IAM Identity Center (SSO) veya `aws login`, CI/CD'de OIDC federation. _(Sızan statik anahtarlar dakikalar içinde otomatik taranıp yüksek maliyetli kötüye kullanıma yol açar.)_
- [ ] **Oturum sürelerini kısa tut:** CLI ve rol assume oturumları için kısa süreli token'lar (ör. 1–8 saat) tercih et; sınırsız veya uzun ömürlü PAT/session token'larından kaçın. _(Çalınan bir oturumun etki penceresini daraltır.)_
- [ ] **Görev bazlı rol ayrımı uygula:** Terraform, container image build, deployment, uygulama runtime, DB migration ve operasyon erişimleri için tek geniş rol yerine ayrı, en az ayrıcalıklı (least privilege) IAM rolleri tanımla. _(Bir bileşenin ele geçirilmesi tüm altyapıya sıçramaz.)_
- [ ] **`iam:PassRole` ve service trust politikalarını sınırla:** `iam:PassRole` yetkisini yalnızca belirli hedef rol ARN'lerine ve `iam:PassedToService` koşuluna bağla; servis trust politikalarına `aws:SourceAccount` ekle. _(Confused deputy saldırılarını ve yetki yükseltmeyi engeller.)_
- [ ] **Çoklu hesap (multi-account) stratejisini baştan planla:** Gerçek production sistemlerde `management`, `development/staging` ve `production` ortamlarını ayrı AWS hesaplarına böl (AWS Organizations + IAM Identity Center + SCP); tek hesapla başlanıyorsa IaC modüllerini `account` ve `environment` parametreli tasarla. _(Ortamlar arası blast radius'u izole eder; ileride yeniden yazımı önler.)_
- [ ] **AWS Free Plan & Organization tuzağına dikkat et:** Yeni AWS Free Plan hesabında Free Tier kredilerini kullanmayı planlıyorsan kredi süresince **AWS Organizations / IAM Identity Center (Organization instance) açma**. _(Organization oluşturmak Free Plan'ı otomatik Paid Plan'a çevirir ve Free Tier kredilerini anında geçersiz kılar.)_
- [ ] **IAM Access Analyzer (External access) etkinleştir:** Kullanılan her aktif bölgede ücretsiz `ACCOUNT` kapsamlı External Access Analyzer aç ve bulguları düzenli kontrol et. _(Yanlışlıkla hesap dışına veya internete açılan S3, IAM, KMS kaynaklarını erken yakalar.)_

---

## 2. FinOps ve Maliyet Kontrolü (Cost & Billing)

- [ ] **Bütçe alarmlarını ilk günden kur:** Kaynak açmadan önce **AWS Budgets** üzerinde aylık bütçe ve çoklu eşik alarmları (ör. %50, %80, %100 gerçekleşen ve öngörülen) tanımla. _(Unutulan veya yanlış ölçeklenen kaynakların ay sonunda sürpriz fatura çıkarmasını önler.)_
- [ ] **Billing bildirimleri ve Cost Anomaly Detection aç:** E-posta fatura/Free Tier uyarılarını ve AWS Cost Anomaly Detection'ı etkinleştir. _(Saatlik ani harcama sıçramalarını bütçe dolmadan fark etmeni sağlar.)_
- [ ] **Standart etiketleme ve Cost Allocation Tags uygula:** Tüm kaynaklara IaC üzerinden ortak `Project` ve `Environment` tag'lerini otomatik uygula ve AWS Billing'de Cost Allocation Tags olarak aktif et. _(Hangi proje veya ortamın ne kadar harcadığını kırılımlı görmeni sağlar.)_
- [ ] **Yayın öncesi saatlik/aylık maliyet hesabı çıkar:** Özellikle sürekli saatlik ücret yazan bileşenleri (NAT Gateway, Multi-AZ RDS, ElastiCache, Fargate/EC2, ALB, public IPv4) kurulumdan önce kalem kalem hesapla. _(Ücretsiz sanılan ağ bileşenleri toplam faturanın büyük kısmını oluşturabilir.)_
- [ ] **Gizli maliyet kalemlerini takip et:** Kullanılmayan EBS volume'ları, eski RDS/EBS snapshot'ları, yüksek log retention süreleri, cross-AZ veri transferi ve NAT Gateway data processing ücretlerini düzenli gözden geçir. _(Kapatılan servislerin arkasında bıraktığı depolama/ağ kalemleri sessizce fatura yazar.)_
- [ ] **Alarmların kesin harcama limiti olmadığını unutma:** AWS Budgets ve Anomaly Detection yalnızca bildirim üretir, kaynakları otomatik durdurmaz; kredi veya bütçe sınırına yaklaşmadan kontrollü teardown planın hazır olsun. _(Bildirim kaçırıldığında harcama durmaksızın devam eder.)_

---

## 3. IaC ve State Yönetimi (Terraform / Terragrunt & State)

- [ ] **Altyapıyı yaşam döngüsüne göre ayır:** Tek monolitik state yerine `bootstrap` (state bucket, temel IAM/OIDC) → `foundation` (VPC, kalıcı DB, secrets, cluster) → `service` (uygulama, cache, CDN, autoscaling) katmanlarına böl. _(Uygulama değişikliklerinin yanlışlıkla VPC veya veritabanını etkilemesini önler.)_
- [ ] **Remote state'i sertleştir:** State'i S3'te şifreli (`encrypt = true`), versiyonlu, Block Public Access açık, TLS zorunlu (`aws:SecureTransport`), `force_destroy = false` ve native locking (`use_lockfile = true`) ile sakla; eski sürümler için noncurrent expiration kuralı ekle. _(State kaybını, eşzamanlı apply çakışmalarını ve düz metin state sızıntısını önler.)_
- [ ] **Sürümleri sabitle ve kilitle:** Terraform, Terragrunt ve provider sürüm aralıklarını pinle; her Terragrunt unit dizininde `.terraform.lock.hcl` dosyasını commit et. _(Ekip üyeleri ve CI arasında beklenmeyen provider kırılmalarını engeller.)_
- [ ] **Hassas ve geçici IaC dosyalarını git dışında tut:** `*.tfstate*`, `.terraform/`, `.terragrunt-cache/`, `*.tfplan` ile gerçek lokal değer dosyalarını (`env.local.hcl`, `local.hcl`, `*.tfvars`) `.gitignore`'a ekle; yalnızca örnek şablonları (`*.hcl.example`, `*.example`) commit et. _(State ve lokal değer dosyaları hassas parametreler ve hesap bilgileri barındırabilir.)_
- [ ] **Tek-kaynak yapılandırma ve katı değişken doğrulaması uygula:** Paylaşılan proje/provider/backend ayarlarını `root.hcl`, ortam-geneli değerleri `env.local.hcl`, katmana özel yerel değerleri ise katman içindeki `local.hcl` içinde yalnızca bir kez tanımla; zorunlu modül değişkenlerinde `default` bırakma ve `validation` kuralları yaz; hesap ID'si veya rol ARN'i gibi ortama özgü değerleri koda gömme. _(Tekrarlanan ayarların kaymasını ve yanlış ortama apply yapılmasını engeller.)_
- [ ] **Ters sırada kontrollü teardown yeteneğini koru:** Altyapı `service → foundation` sırasıyla temizce kaldırılıp yeniden kurulabilmeli; normal teardown `bootstrap` state'ini ve gerekli veri yedeklerini korumalıdır. _(Acil maliyet kesme veya ortam yenileme süreçlerini risksiz hale getirir.)_

---

## 4. CI/CD ve Tedarik Zinciri Güvenliği (GitHub Actions & Supply Chain)

- [ ] **GitHub OIDC güvenini sıkılaştır:** AWS OIDC trust policy'sini yalnızca belirli `owner/repo` ve deployment `environment` (`repo:<owner>/<repo>:environment:<env>`) + `aud = sts.amazonaws.com` ile sınırla. _(Herhangi bir branch veya PR'ın production rolünü assume etmesini engeller.)_
- [ ] **Deployment Environment ve branch koruması kur:** `production` Environment'ını yalnızca korumalı ana branch'e (`main`) sınırla; branch protection / rulesets ile doğrudan push'u kapat ve zorunlu CI kontrollerini etkinleştir. _(İncelenmemiş veya testten geçmemiş kodun production'a çıkmasını engeller.)_
- [ ] **Üçüncü parti GitHub Actions referanslarını tam SHA ile sabitle:** Tüm harici `uses:` satırlarında tag (`@v4`) yerine 40 karakterlik commit SHA kullan. _(Ele geçirilen bir action tag'inin sessizce zararlı kod çalıştırmasını önler.)_
- [ ] **Minimum `permissions:` bloğu tanımla:** Her workflow ve reusable (`workflow_call`) workflow'da yalnızca gereken en dar izinleri (`contents: read`, OIDC için yalnız ilgili job'da `id-token: write`) açıkça belirt. _(Varsayılan geniş `GITHUB_TOKEN` yetkilerinin istismarını engeller.)_
- [ ] **Secret Scanning ve Push Protection'ı aç:** Repository güvenlik ayarlarında Secret Scanning ve Push Protection'ı aktif tut. _(Yanlışlıkla commit edilmeye çalışılan token/key'leri push aşamasında durdurur.)_
- [ ] **Container image'larını değiştirilemez (immutable) yap ve tara:** ECR repository'lerinde tag immutability ve image vulnerability scanning etkinleştir; deployment'larda `latest` yerine commit SHA veya image digest kullan. _(Hangi kodun canlıda çalıştığını kesinleştirir ve bilinen CVE'leri yakalar.)_

---

## 5. Ağ ve Çevre Güvenliği (Network & Edge)

- [ ] **Compute ve veri katmanını private subnet'lerde izole et:** Uygulama task/sunucularına public IP verme; veritabanı ve cache katmanlarını internet route'u olmayan isolated data subnet'lere yerleştir. _(Doğrudan internet saldırı yüzeyini ortadan kaldırır.)_
- [ ] **En az ayrıcalıklı Security Group zinciri kur:** Trafiğe yalnızca beklenen kaynak Security Group ve port üzerinden izin ver (Edge → Internal ALB → App → DB/Cache); `0.0.0.0/0` inbound kurallarını internal katmanlarda kesinlikle kullanma. _(Yatay hareketi / lateral movement sınırlar.)_
- [ ] **Origin bypass'ı engelle:** API için internal ALB + CloudFront VPC Origin, statik/medya S3 bucket'ları için Block Public Access + CloudFront Origin Access Control (OAC) kullan; doğrudan origin URL'lerinden erişimin reddedildiğini (`403` / timeout) test et. _(WAF, CDN ve TLS kurallarının arkadan dolanılarak aşılmasını engeller.)_
- [ ] **Modern TLS ve HTTPS zorunluluğu uygula:** HTTP isteklerini HTTPS'e yönlendir, güncel TLS politikası (`TLSv1.2+`), HSTS başlığı ve otomatik yenilenen ACM sertifikaları kullan. _(Düşük şifreleme protokollerini ve sertifika süresi dolma kesintilerini önler.)_
- [ ] **Proxy güvenini (`TRUST_PROXY`) doğrula:** Uygulama yalnızca gerçek load balancer / CDN CIDR'lerinden gelen `X-Forwarded-For` başlıklarına güvensin. _(Sahte header ile rate-limit bypass ve yanlış IP audit kaydını önler.)_
- [ ] **SSH ve bastion sunucu açma:** Operasyonel erişim için SSH portları ve kalıcı bastion EC2'lar yerine **CloudShell VPC** veya **SSM Session Manager** kullan. _(Açık SSH portu, anahtar dağıtımı ve ek EC2 bakım/maliyet yükünü ortadan kaldırır.)_
- [ ] **Gereksiz ücretli ağ bileşenlerinden kaçın:** S3/DynamoDB için ücretsiz Gateway Endpoint kullan; zorunlu olmadıkça saatlik ücretli Interface Endpoint'ler veya yönetimi zor NACL karmaşası ekleme. _(Maliyeti ve ağ hata ayıklama karmaşıklığını düşürür.)_

---

## 6. Veri, Secrets ve Dayanıklılık (Data, Secrets & Resilience)

- [ ] **Secret'ları koddan ve imajdan tamamen ayır:** Uygulama ve veritabanı parolalarını SSM Parameter Store (`SecureString`) veya AWS Secrets Manager'da sakla; container imajlarına, git'e veya düz metin loglara asla yazma. _(Kod/imaj erişimi olanların veya log okuyucuların secret'lara ulaşmasını engeller.)_
- [ ] **Veritabanı rollerini ayrıştır:** Şema sahibi/migration rolü (`DDL` yetkili) ile uygulama runtime rolünü (`DML` yetkili) ve varsa read-replica rolünü ayır; uygulama asla superuser/owner rolüyle çalışmasın. _(SQL injection veya uygulama hatasında tablo silme/şema bozma riskini sınırlar.)_
- [ ] **Deletion protection ve otomatik yedekleme aç:** Production veritabanlarında deletion protection, otomatik backup retention ve point-in-time recovery (PITR) etkinleştir; yedeklerden geri yüklemeyi (restore) periyodik test et. _(Test edilmemiş yedek, güvenilir yedek değildir.)_
- [ ] **Yüksek erişilebilirlik (HA) ve çoklu AZ tasarla:** Kritik servisleri ve veri katmanlarını en az 2–3 Availability Zone'a dağıt; deployment ve autoscaling sırasında sıfır kesinti hedefle. _(Tek AZ kesintisinde servisin ayakta kalmasını sağlar.)_
- [ ] **Schema migration'ları uygulama başlangıcından ayır:** Migration'ları uygulama container'ları başlarken eşzamanlı koşturmak yerine deploy öncesi tek seferlik izole bir migration task/job olarak çalıştır. _(Çoklu task başlangıcında race condition ve yarım kalan migration'ları önler.)_

---

## 7. Gözlemlenebilirlik, Audit ve Operasyon (Observability & Operations)

- [ ] **Yapısal loglama, korelasyon ve retention belirle:** Uygulama loglarını JSON/yapısal formatta ve `trace_id` / `request_id` korelasyonuyla topla; tüm CloudWatch log group'larına açık retention süresi koy (sonsuz saklama bırakma) ve loglarda secret/PII maskele. _(Hata ayıklamayı hızlandırır ve log depolama maliyetinin kontrolsüz büyümesini engeller.)_
- [ ] **CloudTrail ve audit izini koru:** Hesap düzeyinde API yönetim olaylarının kaydedildiğinden emin ol; kritik uygulama mutasyonlarını da ayrı audit kaydıyla izle. _(Güvenlik olaylarında "kim, ne zaman, ne yaptı?" sorusunu yanıtlanabilir kılar.)_
- [ ] **Sağlık uçlarını (health probes) amacına göre ayır:** Liveness probe'u hafif ve dış bağımlılıksız tut; readiness/status probe'larını ayrı izle ve liveness'a veritabanı bağımlılığı bağlayıp zincirleme restart fırtınası oluşturma. _(Geçici DB yavaşlığında tüm container'ların aynı anda ölmesini engeller.)_
- [ ] **Anlamlı alarmlar kur ve bildirim akışını test et:** 5xx hata oranı, gecikme, CPU/RAM, DB bağlantı havuzu doygunluğu, replication lag, cache eviction ve job queue DLQ için alarmlar tanımla; `Firing` → `Resolved` döngüsünü canlı test et. _(İlk gerçek kesintide çalışmayan alarm sistemi en tehlikeli yanılsamadır.)_
- [ ] **Drift ve post-deployment doğrulamasını standartlaştır:** Yayın sonrası `terragrunt plan` / `terraform plan` ile drift kontrolü, negatif güvenlik testleri (public erişim reddi, sahte XFF) ve synthetic uptime kontrollerini düzenli uygula. _(Konsoldan yapılan manuel değişikliklerin ve sessiz regresyonların birikmesini önler.)_
