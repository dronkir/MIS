#!/usr/bin/env bash
# НФ-04: ежедневная резервная копия БД, шифрование, выгрузка в хранилище РФ вне основной площадки.
# Запуск из cron на хосте: 0 23 * * * /opt/minimis/infra/backup/backup.sh
# Хранение 30 дней задаётся lifecycle-политикой бакета, а не скриптом.
# Файлы пациентов (S3) копируются репликацией бакета в другую зону/провайдера.
set -euo pipefail
cd "$(dirname "$0")/.."
source .env

stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="/tmp/minimis-${stamp}.dump.gpg"

docker compose exec -T db pg_dump -U minimis -Fc minimis \
  | gpg --batch --yes --encrypt --recipient "${BACKUP_GPG_RECIPIENT}" --output "${out}"

aws --endpoint-url "${S3_ENDPOINT}" s3 cp "${out}" "s3://${BACKUP_S3_BUCKET}/db/${stamp}.dump.gpg"
rm -f "${out}"
echo "backup ${stamp} uploaded"
