#!/bin/sh
# Бэкап тома доказательств рисков (risk_evidence) в tar.gz — сервис evidence-backup.
#   evidence-backup            — один бэкап сейчас (внеплановый запуск: docker exec)
#   evidence-backup --daemon   — ежедневно в EVIDENCE_BACKUP_AT (UTC, после бэкапа БД в 02:00)
# Источник монтируется только для чтения; архив — evidence-ГГГГММДД-ЧЧММСС.tar.gz (0600),
# ссылка evidence-latest.tar.gz; архивы старше EVIDENCE_KEEP_DAYS дней удаляются.
# Архив содержит файлы доказательств (могут быть ПДн) — не копировать за пределы сервера.
set -eu
umask 077

SRC="${EVIDENCE_SRC:-/data/risk-evidence}"
DST="${EVIDENCE_BACKUP_DIR:-/backup}"
KEEP_DAYS="${EVIDENCE_KEEP_DAYS:-30}"
AT="${EVIDENCE_BACKUP_AT:-02:30}"

log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') evidence-backup: $*"; }

backup_once() {
    [ -d "$SRC" ] || { log "нет каталога $SRC"; return 1; }
    [ -d "$DST" ] && [ -w "$DST" ] || { log "каталог $DST недоступен на запись"; return 1; }
    name="evidence-$(date -u +%Y%m%d-%H%M%S).tar.gz"
    tmp="$DST/.$name.part"
    rc=0
    # *.tmp — недописанные загрузки; код 1 у GNU tar — файл изменился/удалён во время чтения
    tar -C "$SRC" --exclude='*.tmp' -czf "$tmp" . || rc=$?
    if [ "$rc" -gt 1 ]; then
        rm -f "$tmp"
        log "ошибка tar (код $rc)"
        return 1
    fi
    [ "$rc" -eq 0 ] || log "предупреждение: файлы менялись во время архивации"
    files=$(tar -tzf "$tmp" | grep -vc '/$' || true)
    chmod 600 "$tmp"
    mv "$tmp" "$DST/$name"
    ln -sfn "$name" "$DST/evidence-latest.tar.gz"
    find "$DST" -maxdepth 1 -type f -name 'evidence-*.tar.gz' -mtime +"$KEEP_DAYS" -delete
    find "$DST" -maxdepth 1 -type f -name '.evidence-*.part' -mmin +60 -delete
    log "готово: $name, файлов $files, размер $(du -h "$DST/$name" | cut -f1)"
}

if [ "${1:-}" != "--daemon" ]; then
    backup_once
    exit $?
fi

log "ежедневно в $AT UTC, хранение $KEEP_DAYS дн."
while true; do
    now=$(date -u +%s)
    next=$(date -u -d "today $AT" +%s)
    [ "$next" -gt "$now" ] || next=$(date -u -d "tomorrow $AT" +%s)
    sleep $((next - now))
    backup_once || log "бэкап не выполнен, повтор завтра"
done
