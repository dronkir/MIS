#!/usr/bin/env bash
# НФ-04: ежедневная резервная копия БД, шифрование, выгрузка в хранилище РФ вне основной площадки.
# Запуск из cron на хосте: 0 23 * * * /opt/minimis/infra/backup/backup.sh
# Хранение 30 дней задаётся lifecycle-политикой бакета, а не скриптом.
# Файлы пациентов из MinIO зеркалируются во внешний бакет (mc mirror) тем же скриптом.
# Дополнительно рекомендуется WAL-G для RPO в минуты (docs/architecture.md, 7.4).
set -euo pipefail
cd "$(dirname "$0")/.."
source .env

stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="/tmp/minimis-${stamp}.dump.gpg"

docker compose exec -T db pg_dump -U minimis -Fc minimis \
  | gpg --batch --yes --encrypt --recipient "${BACKUP_GPG_RECIPIENT}" --output "${out}"

aws --endpoint-url "${S3_ENDPOINT}" s3 cp "${out}" "s3://${BACKUP_S3_BUCKET}/db/${stamp}.dump.gpg"
rm -f "${out}"

# файлы пациентов: MinIO -> внешнее S3 (бакет с шифрованием на стороне сервера)
docker run --rm --network minimis_default \
  -e MC_HOST_local="http://${MINIO_USER}:${MINIO_PASSWORD}@minio:9000" \
  -e MC_HOST_remote="https://${S3_ACCESS_KEY}:${S3_SECRET_KEY}@${S3_ENDPOINT#https://}" \
  minio/mc mirror --overwrite local/minimis-files "remote/${BACKUP_S3_BUCKET}/files"
echo "backup ${stamp} uploaded"
