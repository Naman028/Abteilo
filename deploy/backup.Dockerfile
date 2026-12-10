# The backup runner for hosted installations: scripts/backup.sh with the PostgreSQL client tools of the same major
# version as the database (pg_dump must not be older than the server) and GnuPG for the AES-256 encryption.
FROM pgvector/pgvector:0.8.7-pg17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends gnupg \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /backups && chown postgres:postgres /backups
COPY --chmod=0755 scripts/backup.sh /usr/local/bin/backup.sh
USER postgres
WORKDIR /backups
ENTRYPOINT ["bash", "/usr/local/bin/backup.sh"]
CMD ["watch"]
