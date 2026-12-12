# Post-Deployment Plan — nestjs-skeleton

**Kapsam:** İlk AWS production deployment'ı sonrasında altyapının, uygulama entegrasyonlarının, autoscaling ve observability mekanizmalarının doğrulanması.

Pre-Deployment ve Deployment Plan kapsamındaki çalışmalar tamamlanmış olmalıdır.

## 1. Infrastructure Verification

- Terraform state ile gerçek AWS kaynaklarının uyumluluğunu kontrol et. ECS task definition ve desired count için belirlenen ownership ayrımını dikkate al.
- İlk production yayınının GitHub Actions kaydını, aynı commit için operatörün başlattığı başarılı ECS Migration task’ıyla eşleştir. Sonraki production yayınlarında migration’ı workflow’un başlattığını ve API güncellemesinin Migration container’ının başarılı çıkışından sonra gerçekleştiğini mevcut ECS ve GitHub kayıtlarından doğrula.
- AWS kaynaklarının network, AZ dağılımı, routing ve servis configuration'larının Deployment Plan ile uyumunu doğrula.
- IAM yetkilerini, SSM secret injection, PostgreSQL parola doğrulamasını ve PostgreSQL ile Valkey için private ağ erişim sınırlarını doğrula. RDS yönetici bağlantısının yetkili CloudShell VPC operatörüne ayrıldığını ve CI/CD'nin yalnız Migration task'ını başlatabildiğini kontrol et. [Deployment Plan, bölüm 3.2](2-deployment.md#32-postgresql-erişimi-ve-migration-taskı)
- DNS, ACM sertifikaları, CloudFront origin bağlantıları ve doğrudan origin erişim kısıtlamalarını kontrol et.
- ALB → NestJS target group ve health check protokollerinin `HTTP` olduğunu doğrula. Target portuna yalnız ALB security group'undan erişilebildiğini ve ECS container health check'inin HTTP loopback bağlantısını kurduğunu kontrol et. ALB'nin `/api/health/live` üzerinden `204` alıp task'ları healthy olarak işaretlediğini doğrula.

## 2. Observability & Monitoring

### Telemetry

- OpenTelemetry Collector ve Fluent Bit üzerinden Grafana Cloud'a metrics, traces ve logs iletimini doğrula.
- Log/trace correlation, Migration task logları, sidecar diagnostic logları ve Sentry exception tracking'i kontrol et.
- AWS servis metriklerinin Grafana Cloud'a aktarıldığını doğrula.

### Dashboards

Mevcut dashboard'ları yeniden kullan; eksik olanları tamamla.

| Alan        | İzlenecek temel sinyaller                            |
| ----------- | ---------------------------------------------------- |
| Application | Request rate, error rate, latency, heap, RSS         |
| Job Queue   | Queue backlog, job duration, failures, DLQ           |
| ECS         | CPU, memory, running/desired task count              |
| ALB         | Request count, latency, HTTP errors, healthy targets |
| PostgreSQL  | CPU, memory, connections, storage, replica lag       |
| Valkey      | Memory, eviction, rejected commands, CPU credits     |
| CloudFront  | Request count, error rate, cache hit rate            |

### Alerting

- Kritik erişilebilirlik, hata oranı, kaynak tüketimi, database bağlantı kapasitesi, replication lag ve job queue problemleri için gerekli Grafana alert rule'larını oluştur.
- Public HTTPS liveness endpoint'i için 60 saniyelik Synthetic Monitoring yapılandır.
- Alarm bildirimlerinin ve resolved notification akışının çalıştığını doğrula.
- Grafana Cloud kullanımını ve free-tier limitlerini kontrol et.

## 3. Application & Integration Verification

- `/api/health/live`, `/api/health/ready` ve `/api/health/status` endpoint'lerini doğrula.
- NestJS API startup'ında hesabın root ve tüm admin izinleriyle oluşturulduğunu doğrula. Davet e-postasının teslimini, aktivasyonu ve login'i kontrol et. Adres admin hesaplarına kaydedildikten sonra sonraki startup'larda yeni davet gönderilmediğini doğrula.
- API'nin writer'a `app_runtime` ile bağlandığını ve temel yazma, transaction ve pg-boss işlemlerini yapabildiğini doğrula. Reader bağlantısı kullanıldığında API'nin `app_replica` ile yalnız izinli nesneleri okuduğunu kontrol et.
- Birden fazla ECS task arasında authentication, session, cache invalidation ve rate-limit davranışlarını kontrol et.
- Gerçek client IP tespitini ve sahte `X-Forwarded-For` header'ıyla rate-limit bypass yapılamadığını doğrula.
- pg-boss job publishing, consumption ve email delivery akışlarını doğrula.
- CloudFront üzerinden API request forwarding ve HTTP caching davranışını kontrol et.

## 4. Object Storage & CDN Verification

**İlgili issue:** [#19 — Prepare and validate production AWS avatar storage infrastructure](https://github.com/ersinware/nestjs-skeleton/issues/19).

- Production storage adapter'ını kullanan, açıkça etkinleştirilen ve kullanıcı verilerinden izole real-AWS verification akışını hazırla.
- Presigned single PUT ve multipart upload, completion ve abort işlemlerini doğrula.
- CORS, signed header, URL expiration ve conditional write/overwrite protection davranışlarını test et.
- S3 bucket erişim kısıtlamalarını, IAM yetkilerini ve CloudFront OAC erişimini doğrula.
- Pending avatar `no-store` ve permanent avatar immutable caching davranışlarını kontrol et.
- Avatar promotion, replacement ve background cleanup işlemlerini doğrula.
- Pending object expiration, incomplete multipart abort ve noncurrent version lifecycle kurallarını doğrula. Gerçek lifecycle işlemlerinin asenkron gerçekleştiğini dikkate al.
- Storage hatalarının hassas veri içermeden gözlemlenebildiğini doğrula.

## 5. Autoscaling Verification

- Minimum/maksimum task sınırlarını, CPU/memory target tracking politikalarını ve cooldown değerlerini doğrula.
- Sınırlı ve kontrollü kaynak kullanımı oluşturarak otomatik scale-out ve scale-in mekanizmalarını test et.
- Scaling sırasında HTTP erişilebilirliğini, background job işlemlerini ve AZ dağılımını kontrol et.
- Test sonrasında service'in minimum task sayısına döndüğünü doğrula.

## 6. Final Verification & Cost Management

- Tespit edilen problemleri gider ve etkilenen kontrolleri tekrarla.
- Test verilerini ve geçici AWS kaynaklarını temizle.
- AWS kredi bakiyesini, gerçekleşen maliyetleri, budget ve anomaly bildirimlerini kontrol et.
- Kalan krediye göre güvenli yayın süresini belirle; gerektiğinde Deployment Plan'daki kontrollü teardown akışını uygula.
- Doğrulama sonuçlarını ve varsa açık kalan problemleri belgele.

---

**Kapsam dışı:** Resource/capacity testleri, HA/failover testleri, deployment/rollback/shutdown testleri, backup/restore testleri, security hardening ve load/performance testing.

Monitoring kapsamında kaynak metriklerinin izlenmesi korunmuştur; ayrı kapasite testleri yapılmayacaktır. Çıkarılan çalışmalar Deployment Plan'daki mevcut configuration ve kurulum gereksinimlerini değiştirmez.
