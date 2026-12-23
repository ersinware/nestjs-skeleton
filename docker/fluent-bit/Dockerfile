# syntax=docker/dockerfile:1.19

FROM public.ecr.aws/aws-observability/aws-for-fluent-bit:3.5.6@sha256:18d825003ed02cf336fb33c9a1319e4f21381ad0140acc2e1707e04d636341fc
USER 10002:10002
WORKDIR /var/lib/fluent-bit
COPY --chmod=0444 fluent-bit.conf parsers.conf /etc/fluent-bit/
ENTRYPOINT ["/fluent-bit/bin/fluent-bit", "-R", "/etc/fluent-bit/parsers.conf"]
CMD ["-c", "/etc/fluent-bit/fluent-bit.conf"]
