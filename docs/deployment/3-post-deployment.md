# Post-Deployment Plan — nestjs-skeleton

> **Güncellik ve Yaşam Döngüsü:** Bu dosya kalıcı bir ana plandır. Plan üzerinde çalışılırken tamamlanan başlık/adımlar (`[x]`), değişen kararlar, **Yapılanlar** ve **Kalanlar** anlık olarak işlenir; plan her zaman güncel durumu yansıtmalıdır. Kullanıcı onayı olmadan silinmez.

## Kapsam

İlk AWS production deployment'ı sonrasında canlı altyapı sınırlarının, uygulama entegrasyonlarının, storage/CDN sözleşmelerinin, autoscaling ve observability mekanizmalarının doğrulanması.

## Kapsam Dışı

Resource/capacity testleri, HA/failover testleri, deployment/rollback/shutdown testleri, backup/restore testleri, ileri security hardening ve load/performance testing. (Monitoring kapsamında kaynak ve pool metriklerinin izlenmesi korunmuştur; ayrı yük/kapasite testleri yapılmaz.)

## Genel Ön Koşul

[1-pre-deployment.md](1-pre-deployment.md) ve [2-deployment.md](2-deployment.md) kapsamındaki kurulum ve kurulum-içi doğrulamalar tamamlanmış olmalıdır. [2-deployment.md](2-deployment.md) içinde tamamlanan temel altyapı, health check (`204`), Terraform/AWS kaynak varlığı ve ilk bağlantı kontrolleri bu dokümanda tekrarlanmaz.

---

## [ ] 1. Infrastructure Verification

### Ön Koşul

[2-deployment.md](2-deployment.md) Bölüm 5.1 tamamlanmış olmalı.

### Özet

Canlı deployment sonrasında release kayıtlarının tutarlılığı, origin bypass korumaları ve runtime secret/yetki izolasyonu negatif testlerle doğrulanır.

### Amaç

İnternete kapalı olması gereken iç kaynaklara (internal ALB, private S3, RDS, Valkey) dışarıdan doğrudan erişilemediğini ve Terraform ile CD sahipliği arasında state çakışması olmadığını kanıtlamak.

### Kazanım

Doğrulanmış sıfır origin bypass yüzeyi, temiz release izlenebilirliği ve secret sızıntısından arındırılmış runtime ortamı.

### Teknik Kararlar

- Terraform ile CD arasındaki `ignore_changes = [task_definition, desired_count]` sahiplik ayrımı korunur; `foundation` ve `service` state'lerinde beklenmeyen altyapı drift'i bulunmamalıdır.
- İlk production yayınının GitHub Actions kaydı aynı commit için operatörün başlattığı başarılı ECS Migration task'ıyla; sonraki yayınlar ise workflow tarafından başlatılan Migration task'ı ve ardından güncellenen API revision'ıyla eşleşmelidir.
- Doğrudan internal ALB ve S3 bucket origin URL'lerine dışarıdan erişim engellenmiş olmalıdır; yalnızca CloudFront üzerinden erişim sağlanır.

### Eylem Planı

- [ ] **1. [Lokal]** Terragrunt/Terraform `foundation` ve `service` state'leri ile canlı AWS kaynakları arasında beklenmeyen drift olmadığını `plan` üzerinden kontrol et (`ignore_changes` kapsamındaki alanlar hariç).
    - **Doğrulama:** `terragrunt --working-dir infrastructure/environments/production/foundation plan -detailed-exitcode` ve `terragrunt --working-dir infrastructure/environments/production/service plan -detailed-exitcode` çıktılarının beklenmeyen değişiklik göstermediğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [GitHub]** İlk production yayınının GitHub Actions workflow run kaydını aynı commit için çalıştırılan ECS Migration task kaydıyla (sonraki yayınlarda workflow'un başlattığı Migration task'ı ve API rollout sırasıyla) karşılaştır.
    - **Doğrulama:** Migration container'ının başarılı çıkışından sonra API servisinin güncellendiğinin GitHub Actions ve ECS kayıtlarında birebir eşleştiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** İnternetten doğrudan S3 asset bucket endpoint'ine (`s3.eu-north-1.amazonaws.com` / bucket URL'si) istek atarak anonim erişimin reddedildiğini (`403 Forbidden`) test et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [AWS]** Internal ALB'nin genel internete açık olmadığını ve RDS / Valkey endpoint'lerine VPC dışından erişilemediğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **5. [AWS]** Çalışan API ve Migration task'larının log çıktılarında ve container ortamında yetkisiz veya düz metin secret sızıntısı olmadığını kontrol et.
    - **Doğrulama:** Doğrudan S3 bucket erişiminin `403` ile reddedildiğini, internal ALB/RDS/Valkey portlarına VPC dışından bağlantı kurulamadığını ve loglarda SSM secret değerlerinin yer almadığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 2. Observability & Monitoring

### [ ] 2.1. Telemetry & Error Tracking

#### Ön Koşul

[2-deployment.md](2-deployment.md) Bölüm 4.2 ve Bölüm 5.1 tamamlanmış olmalı.

#### Özet

Log/trace korelasyonu (`trace_id`), Migration task logları, Fluent Bit diagnostic logları ve Sentry exception tracking'in canlı ortamda uçtan uca çalıştığı doğrulanır.

#### Amaç

Bir API isteği veya arka plan işinde hata oluştuğunda log, trace ve exception kayıtlarını tekil korelasyon üzerinden izleyebilmek.

#### Kazanım

Recursive logging olmadan çalışan log yönlendirmesi ve korelasyonlu hata/trace takibi.

#### Teknik Kararlar

- Temel metrics/traces/logs ve CloudWatch metrik akışının başlaması [2-deployment.md](2-deployment.md) Bölüm 4.2'de doğrulanır; bu adımda korelasyon, diagnostic loglar ve Sentry entegrasyonu kontrol edilir.
- Fluent Bit diagnostic logları recursive logging oluşturmadan iletilir; ayrı internal metrics pipeline veya HTTP monitoring endpoint'i eklenmez.

#### Eylem Planı

- [ ] **1. [Grafana Cloud]** Canlı bir API isteği üzerinden üretilen trace kaydı ile Loki üzerindeki uygulama loglarının ortak `trace_id` üzerinden eşleştiğini kontrol et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Grafana Cloud]** ECS Migration task loglarının ve Fluent Bit diagnostic loglarının recursive döngü oluşturmadan Loki'de göründüğünü incele.
    - **Doğrulama:** Grafana Explore üzerinde bir `trace_id` ile hem Tempo trace'ine hem ilgili Loki log satırlarına ulaşıldığını doğrula. Migration task loglarının ve Fluent Bit diagnostic loglarının tekrarlayan/sonsuz log üretmeden listelendiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [Sentry]** Kontrollü bir hata senaryosu veya test exception'ı üzerinden Sentry exception tracking akışının aktif olduğunu ve hassas veri sızdırmadığını kontrol et.
    - **Doğrulama:** Sentry projesinde `production` ortam etiketiyle exception kaydının oluştuğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

### [ ] 2.2. Dashboards

#### Ön Koşul

Bölüm 2.1 tamamlanmış olmalı.

#### Özet

Mevcut Grafana Cloud dashboard'ları yeniden kullanılır; eksik paneller tabloda belirtilen tüm uygulama ve AWS sinyallerini kapsayacak şekilde tamamlanır.

#### Amaç

Sistem sağlığını, bağlantı havuzu doygunluğunu ve kaynak tüketimini tek ekrandan izlenebilir hale getirmek.

#### Kazanım

Uygulama, Job Queue, ECS, ALB, PostgreSQL, Valkey ve CloudFront metriklerini kapsayan eksiksiz izleme panelleri.

#### Teknik Kararlar

- Mevcut dashboard'ları yeniden kullan; eksik olanları tamamla.

| Alan        | İzlenecek temel sinyaller                            |
| ----------- | ---------------------------------------------------- |
| Application | Request rate, error rate, latency, heap, RSS         |
| Job Queue   | Queue backlog, job duration, failures, DLQ           |
| ECS         | CPU, memory, running/desired task count              |
| ALB         | Request count, latency, HTTP errors, healthy targets |
| PostgreSQL  | CPU, memory, connections, storage, replica lag       |
| Valkey      | Memory, eviction, rejected commands, CPU credits     |
| CloudFront  | Request count, error rate, cache hit rate            |

#### Eylem Planı

- [ ] **1. [Grafana Cloud]** Mevcut dashboard'ları kontrol edip tablodaki 7 alanın tüm temel sinyallerini (DB connection pool saturation ve Valkey `eviction` / `rejected commands` / `CPU credits` dahil) gösterecek şekilde eksik panelleri ekle.
    - **Doğrulama:** Her 7 alan için dashboard panellerinin canlı veriyle (`No data` hatası olmadan) render edildiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

### [ ] 2.3. Alerting & Synthetic Monitoring

#### Ön Koşul

Bölüm 2.2 tamamlanmış olmalı.

#### Özet

Kritik erişilebilirlik, hata oranı, kaynak tüketimi, DB bağlantı kapasitesi, replication lag ve job queue alarmları ile 60 saniyelik public HTTPS Synthetic Monitoring yapılandırılır ve free-tier limitleri kontrol edilir.

#### Amaç

Kesinti veya kapasite tükenmesi durumlarında proaktif bildirim almak ve ücretsiz Grafana Cloud kotası içinde kalmak.

#### Kazanım

Test edilmiş alert + resolved bildirim döngüsü ve sürekli dış erişilebilirlik denetimi.

#### Teknik Kararlar

- Public HTTPS liveness endpoint'i (`https://nestjs-skeleton.ersinkaraer.com/api/health/live`) için 60 saniyelik Synthetic Monitoring yapılandırılır.
- Grafana Cloud mevcut free-tier hedefi korunur.

#### Eylem Planı

- [ ] **1. [Grafana Cloud]** Kritik erişilebilirlik, 5xx hata oranı, CPU/RAM/heap/RSS tüketimi, DB bağlantı kapasitesi, PostgreSQL replication lag, Valkey bellek/eviction ve job queue failure/DLQ problemleri için Grafana alert rule'larını oluştur.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Grafana Cloud]** `https://nestjs-skeleton.ersinkaraer.com/api/health/live` (`204`) için 60 saniye aralıklı Synthetic Monitoring check'i kur.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [Grafana Cloud]** Kontrollü bir test eşiği ile alarm tetiklenmesini ve ardından `Resolved` bildiriminin gelmesini test et; test sonrası eşiği normal değerine döndür.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [Grafana Cloud]** Grafana Cloud kullanım ekranından ingestion ve active series tüketiminin free-tier limitleri içinde kaldığını kontrol et.
    - **Doğrulama:** Test alarmının hem `Firing` hem `Resolved` bildirimlerinin ulaştığını doğrula. Synthetic Monitoring'in `204` yanıtıyla `Up` durumda olduğunu ve Grafana Cloud kullanımının free-tier sınırları içinde bulunduğunu doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 3. Application & Integration Verification

### Ön Koşul

Bölüm 1 ve Bölüm 2 tamamlanmış olmalı.

### Özet

Readiness/status endpoint'leri, ilk root admin davet akışı, writer/reader DB rol izolasyonu, pool saturation metrikleri, çoklu task arası auth/session/cache/rate-limit tutarlılığı, gerçek client IP / sahte XFF koruması, pg-boss/email akışı ve CloudFront API/TLS/HSTS davranışı canlı ortamda doğrulanır.

### Amaç

Uygulamanın multi-task AWS ortamında veri tutarlılığı, güvenlik sınırları ve ağ protokolleriyle eksiksiz çalıştığını kanıtlamak.

### Kazanım

Üretim trafiğine hazır, çoklu task tutarlılığı ve gerçek IP rate-limit koruması kanıtlanmış NestJS API servisi.

### Teknik Kararlar

- `/api/health/ready` ve `/api/health/status` inceleme amaçlıdır (otomatik task replacement'a bağlanmaz).
- `INITIAL_ROOT_EMAIL` için yalnızca admin kayıtlı değilken tek seferlik davet gönderilir; sonraki task restart/startup'larında tekrar davet gönderilmez.
- API writer için `app_runtime`, lag toleranslı okumalarda `app_replica` kullanır; pool saturation ve kaynak baskısı monitoring metriklerinden izlenir.
- CloudFront API davranışı: `HTTPS` zorunlu, `TLSv1.2_2025`, HSTS aktif, `CachingDisabled`, `AllViewer`, error caching TTL `0` (custom error page dönüşümü yok).
- `TRUST_PROXY` yalnızca doğrulanmış ALB/CloudFront CIDR'lerine güvenir; sahte `X-Forwarded-For` ile rate-limit bypass engellenir.

### Eylem Planı

- [ ] **1. [Canlı API / HTTP]** `/api/health/ready` ve `/api/health/status` endpoint'lerini çağırarak tüm bağımlılıkların (PostgreSQL writer/reader, Valkey cache/session/rate-limit, S3) sağlıklı raporlandığını kontrol et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Canlı API / HTTP]** `http://nestjs-skeleton.ersinkaraer.com` isteğinin `HTTPS`'e yönlendiğini, yanıt header'larında HSTS (`Strict-Transport-Security`) bulunduğunu ve TLS `1.2+` (`TLSv1.2_2025`) ile el sıkışıldığını kontrol et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [Canlı API / HTTP]** İlk startup'ta `INITIAL_ROOT_EMAIL` adresine root admin davet e-postasının ulaştığını, aktivasyon ve login'in çalıştığını kontrol et; yeni bir task başlangıcında veya restart'ta aynı adrese tekrar davet gönderilmediğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [Canlı API / HTTP]** Çoklu ECS task çalışırken login, session yenileme, logout/revocation, HTTP/Redis cache invalidation ve rate-limit sayaçlarının task'lar arasında tutarlı çalıştığını test et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **5. [Canlı API / HTTP]** Sahte `X-Forwarded-For` header'ı göndererek rate-limit'in bypass edilemediğini ve audit/log kayıtlarında gerçek client IP'nin yakalandığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **6. [Canlı API / HTTP]** CloudFront üzerinden hata üreten bir istek (ör. `404` / `400`) göndererek error caching TTL'in `0` olduğunu ve uygulamanın orijinal JSON hata yanıtının custom error page ile değiştirilmediğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **7. [Canlı API / HTTP]** E-posta tetikleyen bir akışla (ör. davet/onay) pg-boss job publishing, worker consumption ve SMTP/email teslimatını uçtan uca test et.
    - **Doğrulama:** `/api/health/ready` ve `/api/health/status` yanıtlarının sağlıklı olduğunu, root admin aktivasyonunun tek seferlik çalıştığını doğrula. Çoklu task arası session/cache/rate-limit tutarlılığının ve sahte XFF engelinin çalıştığını doğrula. HTTP→HTTPS redirect, HSTS header ve orijinal error JSON yanıtının korunduğunu doğrula. pg-boss işinin tamamlanıp e-postanın teslim edildiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **8. [AWS]** Test trafiği sırasında RDS writer/reader üzerindeki aktif bağlantıları incele.
    - **Doğrulama:** API'nin writer'a `app_runtime`, reader'a `app_replica` ile bağlandığını ve bağlantı sayılarının belirlenen bütçe dahilinde kaldığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **9. [Grafana Cloud]** Test trafiği sırasında dashboard'lardaki DB pool bekleme/saturation ile Valkey bellek/eviction/rejected commands metriklerini incele.
    - **Doğrulama:** Pool saturation ve Valkey eviction/rejected commands değerlerinin anormal kaynak baskısı göstermediğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 4. Object Storage & CDN Verification

### Ön Koşul

Bölüm 3 tamamlanmış olmalı.

**İlgili issue:** [#19 — Prepare and validate production AWS avatar storage infrastructure](https://github.com/ersinware/nestjs-skeleton/issues/19).

### Özet

Production storage adapter'ını kullanan izole real-AWS verification akışı hazırlanır; presigned/multipart upload, CORS, conditional write, pending `no-store` vs permanent `immutable` CDN cache, pending error cache etkileşimi, avatar lifecycle/cleanup ve güvenli hata gözlemlenebilirliği doğrulanır.

### Amaç

Kullanıcı verilerinden izole şekilde S3 + CloudFront OAC + uygulama cache/temizlik sözleşmelerinin gerçek AWS ortamında birebir çalıştığını doğrulamak.

### Kazanım

#19 issue gereksinimleri tam karşılanmış, cache zehirlenmesi veya overwrite riski olmayan güvenli avatar dağıtım hattı.

### Teknik Kararlar

- Verification akışı açıkça etkinleştirilmeli ve gerçek kullanıcı verilerinden tamamen izole olmalıdır.
- CDN yalnızca `GET` ve `HEAD` viewer method'larına izin verir; yazma/silme/list yetkisi yoktur.
- Pending avatar: `Cache-Control: no-store`; Permanent avatar: `public, max-age=31536000, s-maxage=31536000, immutable`.
- Asset hata cache'i pending object delivery'yi engellememelidir.
- S3 lifecycle kuralları (pending 7 gün, incomplete multipart 1 gün, noncurrent 7 gün) AWS tarafından asenkron çalıştırılır.

### Eylem Planı

- [ ] **1. [Proje]** Production storage adapter'ını kullanan, açıkça etkinleştirilen ve kullanıcı verilerinden izole real-AWS verification akışını / test betiğini hazırla.
    - **Doğrulama:** Verification akışının varsayılan CI/E2E koşularında kazara AWS'ye çıkmadığını ve izole test prefix/kullanıcı verisi kullandığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [AWS]** Hazırlanan izole akışla presigned single `PUT` ve multipart upload (upload, completion ve abort) işlemlerini çalıştır.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** CORS (izinli origin, `PUT`, `ETag` exposed, `300s`), signed header kısıtları, URL expiration (maksimum 5 dk) ve conditional write / overwrite protection davranışlarını test et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [AWS]** `nestjs-skeleton-assets.ersinkaraer.com` üzerinden pending avatar (`no-store`) ve permanent avatar (`immutable`) `Cache-Control` header'larını doğrula; bir pending object henüz yüklenmeden önce istenip hata alındığında dahi yükleme sonrası pending delivery'nin engellenmediğini (error cache çakışması olmadığını) kontrol et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **5. [AWS]** CDN üzerinden `PUT`/`DELETE`/`POST` gibi `GET`/`HEAD` dışı method'ların reddedildiğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **6. [AWS]** Avatar promotion, replacement ve background cleanup işlemlerini çalıştır; pending object expiration, incomplete multipart abort ve noncurrent version lifecycle kurallarının bucket üzerinde asenkron işleyişe uygun yapılandırıldığını ve storage hata loglarının hassas/imzalı URL veya credential sızdırmadığını kontrol et.
    - **Doğrulama:** Single PUT, multipart upload/abort, CORS ve conditional write testlerinin geçtiğini doğrula. Pending `no-store`, permanent `immutable`, hata sonrası pending delivery ve `GET`/`HEAD` dışı method reddinin çalıştığını doğrula. Promotion/replacement/cleanup işlemlerinin başarıyla tamamlandığını ve storage hata loglarında hassas veri olmadığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 5. Autoscaling Verification

### Ön Koşul

Bölüm 3 tamamlanmış olmalı.

### Özet

Kontrollü kaynak kullanımıyla ECS Target Tracking (CPU %60 / Memory %70), cooldown süreleri (60s out / 300s in), scale-out / scale-in sırasında HTTP/job sürekliliği ve 3 AZ dağılımı doğrulanır.

### Amaç

Yük altında servisin otomatik büyüyüp 3 AZ'ye dengelenebildiğini ve yük düştüğünde minimum task sayısına (2) güvenli dönebildiğini doğrulamak.

### Kazanım

Ölçeklenme sırasında kesintisiz HTTP/job işleyişi ve gereksiz kaynak israfını önleyen doğrulanmış scale-in davranışı.

### Teknik Kararlar

- Minimum task: `2`, Maximum task: `3`, Target Tracking: CPU `%60` / Memory `%70`, Scale-out cooldown: `60s`, Scale-in cooldown: `300s`.
- Kapsam dışı notu gereği büyük ölçekli load/performance testi yapılmaz; yalnızca scaling tetikleyecek kadar sınırlı ve kontrollü kaynak kullanımı oluşturulur.

### Eylem Planı

- [ ] **1. [AWS]** ECS servisinde ve Application Auto Scaling politikalarında min `2` / max `3` task, CPU `%60` / Memory `%70` ve `60s`/`300s` cooldown ayarlarını kontrol et.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [AWS]** Sınırlı ve kontrollü bir yük oluşturarak task sayısının `2` → `3` şeklinde scale-out olmasını tetikle; 3. task'ın üçüncü AZ'ye yerleştiğini, bu sırada HTTP isteklerinin ve background job'ların kesintisiz çalıştığını gözlemle.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** Yükü durdurup scale-in cooldown sonrası servisin tekrar minimum task sayısına (`2`) döndüğünü izle.
    - **Doğrulama:** Task sayısının `2 → 3 → 2` döngüsünü hatasız tamamladığını, scaling sırasında `5xx` veya başarısız job oluşmadığını ve 3 task iken 3 farklı AZ'ye dağılım sağlandığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 6. Final Verification & Cost Management

### Ön Koşul

Bölüm 1–5 tamamlanmış olmalı.

### Özet

Tespit edilen sorunlar giderilip etkilenen kontroller tekrarlanır, test verileri temizlenir, AWS kredi bakiyesi ile gerçekleşen maliyetler kontrol edilir ve doğrulama sonuçları belgelenir.

### Amaç

Canlı ortamı temiz bırakmak, kredi sınırı içinde kalmak ve yayın sürdürülmeyecekse `bootstrap` state'ini koruyarak **sıfır depolama maliyeti dahil toplamda sıfır maliyet** hedefiyle kontrollü teardown kararını vermek.

### Kazanım

Doğrulanmış ve belgelenmiş production durumu, temiz test sonrası ortam ve kontrollü maliyet yönetimi.

### Teknik Kararlar

- Ücretli kaynaklar kredi sınırı (100 USD kullanım / 40 USD rezerv) içinde kontrollü kaldırılabilmeli; gerekli verilerin yedeği doğrulanmalı ve `bootstrap` state korunmalıdır.

### Eylem Planı

- [ ] **1. [Proje]** Bölüm 1–5 sırasında tespit edilen problemleri gider, etkilenen doğrulama adımlarını tekrarla ve doğrulama sonuçlarını / ölçülen değerleri / varsa açık kalan problemleri belgeleyip arşivle.
    - **Doğrulama:** Açık kalan kritik hata olmadığını ve doğrulama raporunun tamamlandığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [AWS]** Doğrulama sırasında oluşturulan tüm test kullanıcılarını, test avatarlarını/S3 objelerini ve geçici AWS kaynaklarını temizle.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** AWS Billing & Cost Management üzerinden kalan kredi bakiyesini, gerçekleşen günlük/saatlik maliyetleri, Budget ve Cost Anomaly Detection bildirimlerini incele.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [AWS]** Kalan krediye göre güvenli yayın süresini hesapla; yayın sürdürülmeyecekse **sıfır depolama maliyeti dahil toplamda sıfır maliyet** hedefiyle [2-deployment.md](2-deployment.md) kapsamındaki ters sıra (`service → foundation`) teardown akışını (`bootstrap` state'ini koruyarak) uygula.
    - **Not (RDS Durdurma vs. Komple Kaldırma):** RDS Multi-AZ DB Cluster geçici olarak durdurulsa (`stop-db-cluster`) bile AWS **en fazla 7 gün** kapalı kalmasına izin verir; 7. günün sonunda cluster **otomatik olarak yeniden başlar** ve saatlik compute ücreti tekrar yazmaya başlar. Uzun süreli/kalıcı kapatma ve tam maliyet sıfırlaması (sıfır depolama ve compute maliyeti) için durdurmak yerine komple kaldırma adımları izlenmelidir:
        1. `service` katmanı kaldırıldıktan sonra `foundation` destroy öncesinde RDS için `deletion_protection = false` yapılıp uygulanır (`deletion_protection = true` ve `check-terraform-plan.mjs` doğrudan silmeyi engeller).
        2. `foundation` teardown çalıştırılır (`skip_final_snapshot = false` nedeniyle `nestjs-skeleton-production-postgres-final` snapshot'ı alınır).
        3. Hedeflenen sıfır depolama maliyeti için teardown sonrası oluşan final RDS snapshot'ı (ve S3/ECR içerikleri gibi ücret yazabilecek tüm kalıntılar) ayrıca temizlenir.
    - **Doğrulama:** Test verilerinin temizlendiğini, kredi bakiyesinin rezerv sınırı altına düşmediğini ve karar verilen durumun (yayında kalma veya kontrollü teardown) temiz tamamlandığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_

---

## [ ] 7. Clean-Slate Rehearsal & Deployment Documentation

### Ön Koşul

Bölüm 6 tamamlanmış olmalı.

### Özet

Tek seferlik tam sıfırdan kurulum provası (`clean-slate teardown` → dış servis değer/token temini dahil `bootstrap` + `foundation` + DB rol/migration/grant el sıkışması + ilk API yayını + temel canlı doğrulama) yürütülür; bu gerçek kurulum akışı üzerinden kalıcı adım adım deployment rehberi oluşturulur, `docs/deployment/postgresql/README.md` dosyasının nihai durumu belirlenir ve [aws-production-checklist.md](aws-production-checklist.md) maddeleri gerçekleşen kurulumla karşılaştırılarak denetlenir.

### Amaç

Hem altyapının ve dış entegrasyon kurulumunun gerçek bir sıfırdan kurulumda eksiksiz çalıştığını tek seferde kanıtlamak hem de repoda parçalı, güncel olmayan veya çakışan kurulum dokümantasyonu bırakmadan gelecekteki operatörler için tek, doğrulanmış bir adım adım başvuru rehberi sunmak.

### Kazanım

Uçtan uca sıfırdan doğrulanmış deployment prosedürü ve dış bağımlılıkların (Grafana Cloud token'ları, SMTP/Resend, Sentry, Cloudflare vb.) temin adımlarını da içeren kalıcı, sade ve tekrarsız deployment dokümantasyonu.

### Teknik Kararlar

- **Tek seferlik tam sıfırlama (`clean-slate teardown`):** Yalnızca bu sıfırdan kurulum provası içindir (normal operasyonel teardown `bootstrap` state'ini kapsamaz). Silme sırası kesinlikle `service → foundation → bootstrap → SSM parametreleri` şeklindedir _(SSM parametreleri en son silinir; `foundation destroy` sırasında `ephemeral.aws_ssm_parameter` referansı okunabilir olmalıdır)_. Teardown için yapılan tüm geçici konfigürasyon veya backend değişiklikleri tamamlandıktan sonra çalışma ağacından geri alınır.
- **Sıfırdan kurulum provası akışı:**
    1. `bootstrap` kurulumu (`local state → apply → init -migrate-state` ile S3 backend'e geçiş ve lokal `terraform.tfstate*` temizliği),
    2. Dış servis değerlerinin temini ve SSM Parameter Store girişi (`provision-ssm-secrets.mjs` dışındaki harici parametreler: `app/email-api-key`, `app/sentry-dsn`, `observability/otlp-*`, `observability/loki-*` — `Standard` tier, `aws/ssm` KMS key, `Project`/`Environment` tag'leri; değerler asla loglanmadan) ve Cloudflare/GitHub ortam değişkenlerinin doğrulanması,
    3. `foundation init` ve `foundation apply` (VPC, RDS Multi-AZ, DB SSM URL'leri, ECR, ARM64 `migration` + `fluent-bit` build/push ve ilk Migration task revision'ı),
    4. Veritabanı rol bootstrap, migration ve otomatik grant akışı (operatör-özel `nestjs-skeleton-production-db-bootstrap` ECS task'ı `exitCode: 0` → `migration` task'ı ile `npm run db:migrate && npm run db:grants:apply` `exitCode: 0`),
    5. GitHub Actions `deploy.yml` ile ilk API yayını ve temel canlı doğrulama (`/api/health/live` `204`, log/metrics/traces akışı),
    6. Maliyet kontrolü: `foundation apply` ile RDS Multi-AZ + Regional NAT Gateway ayağa kalkacağı için prova mümkünse aynı oturumda arka arkaya tamamlanır; yayında kalınmayacaksa Bölüm `6` Adım `4`'teki ters sıra teardown uygulanır.
- Kalıcı deployment dokümantasyonu yalnızca bu provada ve kurulum boyunca gerçekleşen, doğrulanmış adımları yansıtmalı; dış değerlerin/token'ların nereden ve nasıl temin edileceğini (secret değerlerini yazmadan) adım adım açıklamalı ve geçici plan/checklist artıklarıyla çakışmamalıdır.
- **GitHub Repository ve Environment Kurulumu:** Kalıcı adım adım deployment rehberi, yeni bir GitHub repository'si açılırken uygulanması gereken tüm GitHub yapılandırmalarını da adım adım içermelidir:
    1. `development` ve `main` branch protection / ruleset kuralları (doğrudan push kapalı, PR zorunlu, zorunlu CI check'leri ve doğrusal/temiz merge kuralları),
    2. `production` GitHub Environment oluşturma (deployment branch policy yalnızca `main`, gerekli koruma/onay kuralları),
    3. Repository ve `production` Environment variables & secrets tanımları (AWS OIDC role ARN'leri, AWS region, ECR/ECS/Cloudflare değerleri vb. — secret değerleri asla dokümana yazılmadan).
- Geçici `docs/deployment/temp.aws-startup.md` (ve varsa `docs/deployment/temp.5.1-clean-slate-teardown.md`) dosyaları, kalıcı adım adım deployment rehberi tamamlandıktan sonra kullanıcı onayıyla silinir.
- İlk kurulumda `aws_ecs_task_definition.api` ve `aws_ecs_service.api` lokal CLI üzerinden `terragrunt apply` ile oluşturulur; sonraki uygulama release'leri Terraform yerine GitHub Actions (`github_deployment` rolü) üzerinden doğrudan ECS API'siyle (`RegisterTaskDefinition` + `UpdateService`) güncellenir. `ignore_changes = [task_definition, desired_count]` nedeniyle altyapı/env kaynaklı task definition değişikliklerinin servis üzerinde devreye alınması için sonraki CI/CD release'i veya kontrollü `ecs:UpdateService` gerektiği açıkça belirtilir.
- Grafana Cloud için iki ayrı scoped Access Policy token'ı oluşturma adımı (Collector: `metrics:write`, `traces:write`; Fluent Bit: `logs:write`, okuma/yönetim yetkisi yok) ve karşılık gelen SSM parametreleri (`/nestjs-skeleton/production/observability/otlp-endpoint`, `otlp-headers`, `loki-host`, `loki-instance-id`, `loki-token`) kalıcı deployment dokümanında adım adım yer almalıdır.
- **Grafana Cloud CloudWatch Metric Scrape (Hazır ama Aktive Edilmedi):** AWS tarafındaki IAM rolü (`nestjs-skeleton-production-grafana-integration-role`, `sts:ExternalId` trust policy ve `cloudwatch:GetMetricData`/`cloudwatch:ListMetrics`/`tag:GetResources` salt-okunur Customer Managed Policy) ve ECS `containerInsights = "enhanced"` yapılandırması `bootstrap`/`foundation` katmanlarında hazırdır; ancak mevcut AWS hesabında Free Tier kredilerini korumak için `Activate advanced features` kapalı bırakıldığından AWS'nin arka plandaki `p-bjrobjtd` SCP'si cross-account `sts:AssumeRole` (ve `us-east-1` `tag:GetResources`) çağrılarını engellemektedir. Kalıcı adım adım deployment dokümanında bu durum açıkça belgelenmeli ve `Activate advanced features` açıldıktan sonra proje/Terraform değişikliği gerektirmeden yalnızca Grafana Cloud UI üzerinden yapılacak adımlar yer almalıdır:
    1. AWS hesabında `Activate advanced features` açılıp `p-bjrobjtd` SCP kısıtlamasının kalktığı doğrulanır.
    2. Grafana Cloud UI → `Observability → Cloud provider → AWS → Configuration → AWS accounts → Create new account` ekranında hazır IAM rol ARN'i (`arn:aws:iam::<aws_account_id>:role/nestjs-skeleton-production-grafana-integration-role`) ile `eu-north-1` ve `us-east-1` bölgeleri bağlanır.
    3. Desteklenen servisler (`ECS`, `RDS`, `ElastiCache`, `ALB`, `S3`, `NAT Gateway`, `CloudFront`) için 2 dakikalık CloudWatch Metric Scrape job'u oluşturulur.
- `docs/deployment/postgresql/README.md` için nihai karar (koruma, yeni genel bir `.md` dosyasına referans verme veya silme) tüm deployment dokümantasyon yapısı birlikte değerlendirilerek verilir.

### Eylem Planı

- [ ] **1. [Lokal / AWS]** Tam sıfırlama (`clean-slate teardown`) uygula: `service` (S3 asset bucket versiyonları dahil) → `foundation` (RDS `deletion_protection`/final snapshot, ECR imajları, CloudTrail + log bucket) → `bootstrap` (local state'e çekip `tfstate` bucket'ını boşaltarak `destroy` + geçici lokal `terraform.tfstate*` temizliği) → `/nestjs-skeleton/production/` SSM parametrelerinin tamamını sil ve geçici değişiklikleri geri al.
    - **Doğrulama:** AWS'de `nestjs-skeleton-production-*` kaynaklarının ve `/nestjs-skeleton/production/` SSM parametrelerinin kalmadığını, `git status`'ün geçici değişiklik içermediğini doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **2. [Lokal / AWS / Dış Servisler]** Sıfırdan kurulum provasını uçtan uca çalıştır: `bootstrap` (`local state → S3 init -migrate-state`), dış servis değerlerinin/token'larının temini ve SSM Parameter Store girişi (Grafana Cloud OTLP/Loki token'ları, SMTP/Resend, Sentry vb.), `foundation init/apply`, veritabanı rol bootstrap ve migration/grant akışı (`nestjs-skeleton-production-db-bootstrap` ECS task'ı `exitCode: 0` → `migration` task'ı ile otomatik `db:migrate && db:grants:apply` `exitCode: 0`) ve `deploy.yml` ile ilk API yayını + temel canlı doğrulama (`/api/health/live` `204`, log/metrics/traces akışı). Tüm gerçek komutları ve dış kaynak temin adımlarını (secret/token değerleri olmadan) kayıt altına al.
    - **Doğrulama:** Sıfırdan kurulum sonunda `bootstrap`/`foundation`/`service` state'lerinin S3 backend'de temiz durumda olduğunu, `/api/health/live` adresinin `204` döndürdüğünü ve temel telemetry akışının çalıştığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **3. [AWS]** Prova tamamlandıktan sonra yayında kalınmayacaksa Bölüm `6` Adım `4`'teki ters sıra teardown akışını uygulayarak maliyeti sıfırla.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **4. [Proje]** `docs/deployment/postgresql/README.md` dosyasının içeriğini ve güncelliğini incele; sıfırdan kurulum provasında doğrulanan gerçek akışa dayanarak (GitHub repository kurulumu — `development`/`main` PR zorunlu branch protection/ruleset kuralları, `production` Environment, variables/secrets — ve dış servis değerlerinin/token'ların temini dahil) kalıcı adım adım deployment rehberini (ör. `docs/deployment/README.md`) oluştur ve `docs/deployment/postgresql/README.md` dosyasını ya sil ya da yeni rehbere referans verecek şekilde düzenle.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
- [ ] **5. [Proje]** [aws-production-checklist.md](aws-production-checklist.md) içindeki tüm maddeleri gerçekleşen deployment ile karşılaştırarak gözden geçir; kasıtlı istisnaları (ör. Free Plan / `Activate advanced features` kısıtları) ve kurulum sırasında öğrenilen yeni kalıcı best practice'leri belgeye yansıt.
    - **Doğrulama:** `docs/deployment/` altındaki dokümanlar arasında kırık bağlantı, çelişkili talimat veya gereksiz tekrar olmadığını ve [aws-production-checklist.md](aws-production-checklist.md) denetiminin tamamlandığını doğrula.
    - **Yapılanlar:** _(İş bittikten sonra eklenir.)_
