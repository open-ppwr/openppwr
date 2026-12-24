# The flow of one rehearsal. Sourced by rehearse-upgrade.sh.
src_of() {   # src_of <git ref> <name>: the scripts/installer and deploy trees of that commit, extracted once
  local dir="$WORK/src-$2"
  if [ ! -d "$dir" ]; then mkdir -p "$dir"; git -C "$REPO_W" archive "$1" scripts/installer deploy | tar -x -C "$dir"; fi
  echo "$dir"
}
fp() { tool "$1" "fp-$2" rehearse-fingerprint.mjs "${@:3}"; }      # fp <image> <tag> <args>
need() { "$@" || { step "FAILED: $*"; REPORT_FAIL=$((REPORT_FAIL+1)); return 1; }; }
REPORT_FAIL=0

# The version the web port serves: 2.0.0 answers /v2/version (and /v1 with 410), 1.4.0 and older only /v1/version.
served_version() {
  local base="http://127.0.0.1:$(envval OPENPPWR_WEB_PORT)"
  { curl -sf "$base/v2/version" || curl -sf "$base/v1/version"; } | node -p 'const j=JSON.parse(require("fs").readFileSync(0));j.version+" migration "+j.migrationLevel'
}

main() {
  step "RUN=$RUN from=$FROM new=$NEW_IMAGE"
  local origin_image; origin_image=$(image_of "$FROM")
  local new_rev; new_rev=$(docker image inspect "$NEW_IMAGE" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^OPENPPWR_REVISION=//p')
  local src140 srcnew; src140=$(src_of "$(ref_of 1.4.0)" 140); srcnew=$(src_of "${SRC_REV:-$new_rev}" new)
  PGIMG=$(grep -o 'postgres:[0-9.]*-alpine@sha256:[0-9a-f]*' "$srcnew/deploy/community/docker-compose.yml" | head -1)
  docker image inspect "$PGIMG" >/dev/null 2>&1 || docker pull "$PGIMG" >/dev/null 2>&1

  # 1. the origin release, its own data
  write_env "$origin_image" "$FROM"; install_compose "$FROM"; SRC_CUR=$(src_of "$(ref_of "$FROM")" "$FROM")
  dc up -d postgres migrate api web >"$WORK/up-origin.log" 2>&1 || { step "origin stack did not start"; tail -5 "$WORK/up-origin.log"; return 2; }
  wait_ready || { step "origin stack not ready"; return 2; }
  step "origin $FROM up: $(served_version)"
  need tool "$origin_image" seed rehearse-seed.mjs journey | tee "$WORK/seed-origin.log" | tail -12

  need tool "$origin_image" second rehearse-seed.mjs second | tee "$WORK/seed-second.log" | tail -12

  # 2. every older release is raised to 1.4.0 by the installer of 1.4.0 (its own `upgrade`)
  if [ "$FROM" != 1.4.0 ]; then
    SRC_CUR=$src140
    step "HOP $FROM -> 1.4.0 (installer of 1.4.0: upgrade)"
    ( inst_in "$src140" upgrade "$(image_of 1.4.0)" ) > "$WORK/hop-140.log" 2>&1; step "hop rc=$?"; tail -4 "$WORK/hop-140.log"
    wait_ready || step "1.4.0 not ready"
    step "now: $(served_version)"
  fi

  # 3. the 1.4.0 reference state
  SRC_CUR=$src140
  need fp "$(image_of 1.4.0)" base capture /art/baseline-140.json
  need tool "$(image_of 1.4.0)" apicap rehearse-verify.mjs api-capture | tail -2
  local dump_before; dump_before=$(plain_dump "$WORK/dump-140-before.sql"); step "dump 1.4.0 sha256=$dump_before bytes=$(wc -c < "$WORK/dump-140-before.sql")"

  # the installer's own backup key, as a deployment holds it: the recipient certificate under the root, the private key outside it
  ( OPENPPWR_BACKUP_KEY_OUT="$WORK/backup-private.pem" inst_in "$srcnew" backup_key init ) > "$WORK/backup-key.log" 2>&1; step "backup-key init rc=$? $(grep -o 'BACKUP_KEY_PASS[^ ]*' "$WORK/backup-key.log" | head -1)"
  export OPENPPWR_BACKUP_PRIVATE_KEY="$WORK/backup-private.pem"

  # 4. the upgrade to 2.0.0: the installer of the new release, its own `upgrade` (check, backup, env back-fill, compose swap, migrate)
  SRC_CUR=$srcnew
  step "UPGRADE 1.4.0 -> $NEW_IMAGE (installer of $new_rev: upgrade)"
  ( inst_in "$srcnew" upgrade "$NEW_IMAGE" ) > "$WORK/upgrade-new.log" 2>&1; step "upgrade rc=$?"; tail -12 "$WORK/upgrade-new.log" | cut -c1-240
  docker logs "$RUN-migrate-1" > "$WORK/migrate-new.log" 2>&1
  # negative control (point 7): the damage a faulty migration would do, done in its place; the checks below have to notice it
  if [ -n "$MUTATE" ]; then tool "$NEW_IMAGE" mutate rehearse-mutate.mjs "$MUTATE" | tee "$WORK/mutate.log"; step "NEGATIVE CONTROL $MUTATE applied"; fi
  wait_ready || { step "2.0.0 not ready"; for s in api assessor verifier web; do docker logs --tail 40 "$RUN-$s-1" > "$WORK/fail-$s.log" 2>&1; done; }
  step "now: $(curl -s "http://127.0.0.1:$(envval OPENPPWR_WEB_PORT)/health" | head -c 200)"
  fp "$NEW_IMAGE" cmp compare /art/baseline-140.json /art/compare-140-to-new.json > "$WORK/compare.log" 2>&1 || { step "FAILED: record comparison"; REPORT_FAIL=$((REPORT_FAIL+1)); }; cut -c1-1500 "$WORK/compare.log"
  # 3-5. what the upgraded product says about the old data: audit chains, old dossiers (with the hash held by the database), artifacts, /v2 answers
  need tool "$NEW_IMAGE" verify rehearse-verify.mjs after | tee "$WORK/verify.log" | cut -c1-330
  need tool "$NEW_IMAGE" k1 rehearse-verify.mjs k1 | tee "$WORK/verify-k1.log" | cut -c1-330
  # 7b. the ordinary restore of a 2.0.0 copy on 2.0.0 (the installer's own backup and restore, encrypted): the records are the same after it
  fp "$NEW_IMAGE" same1 capture /art/before-restore-200.json > /dev/null 2>&1
  ( inst_in "$srcnew" backup "$ROOT/backups/same-version" ) > "$WORK/backup-200.log" 2>&1; step "backup of 2.0.0 rc=$? $(grep -o 'BACKUP_PASS path=[^ ]*' "$WORK/backup-200.log" | head -1) encrypted_members=$(ls "$ROOT/backups/same-version" 2>/dev/null | grep -c '\.enc$')"
  ( OPENPPWR_CONFIRM_RESTORE=yes inst_in "$srcnew" restore "$ROOT/backups/same-version" ) > "$WORK/restore-200.log" 2>&1; step "restore of 2.0.0 on 2.0.0 rc=$?"; grep -E "RESTORE_|ERROR|error" "$WORK/restore-200.log" | head -5 | cut -c1-200
  wait_ready || { step "2.0.0 not ready after the same-version restore"; REPORT_FAIL=$((REPORT_FAIL+1)); }
  fp "$NEW_IMAGE" same2 compare /art/before-restore-200.json /art/compare-same-version-restore.json > "$WORK/compare-same-version.log" 2>&1 || { step "FAILED: records differ after the same-version restore"; REPORT_FAIL=$((REPORT_FAIL+1)); }; cut -c1-400 "$WORK/compare-same-version.log"

  # 8a. the control for the way back: the restore command the installer used to run (pg_restore --clean --if-exists into the live database), on a COPY
  # of the 2.0.0 database and with the copy of 1.4.0 the upgrade took. It is expected to fail on the foreign keys of the 2.0.0 tables; it runs
  # only on the copy, never on the database in use, and it is here to show that this rehearsal can see the failure the real rollback must not have.
  if [ "$OLD_RESTORE_CONTROL" = 1 ]; then
    local prevb; prevb=$(cat "$STATE/previous-backup" 2>/dev/null)
    ( inst_in "$srcnew" cms_decrypt "$prevb/openppwr.pgdump.gz.enc" "$WORK/prev.pgdump.gz" "$OPENPPWR_BACKUP_PRIVATE_KEY" "" ) > "$WORK/old-restore-decrypt.log" 2>&1
    gzip -dc "$WORK/prev.pgdump.gz" > "$WORK/prev.pgdump"
    dc exec -T postgres psql -U openppwr_migrator -d postgres -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS oldcode WITH (FORCE)" -c "CREATE DATABASE oldcode OWNER openppwr_migrator" > /dev/null
    dc exec -T postgres pg_dump -U openppwr_migrator -d openppwr --format=custom > "$WORK/live.pgdump"
    dc exec -T postgres pg_restore -U openppwr_migrator -d oldcode --no-owner < "$WORK/live.pgdump" > /dev/null 2>&1
    dc exec -T postgres pg_restore -U openppwr_migrator -d oldcode --clean --if-exists --no-owner < "$WORK/prev.pgdump" > "$WORK/old-restore.log" 2>&1
    local oldrc=$?
    step "OLD RESTORE COMMAND on a copy: rc=$oldrc errors=$(grep -c '^pg_restore: error' "$WORK/old-restore.log") (rc 0 would mean this rehearsal cannot see the failure) first: $(grep -m1 'cannot drop' "$WORK/old-restore.log" | cut -c1-200)"
    [ "$oldrc" != 0 ] || { step "FAILED: control did not fail"; REPORT_FAIL=$((REPORT_FAIL+1)); }
    dc exec -T postgres psql -U openppwr_migrator -d postgres -q -c "DROP DATABASE IF EXISTS oldcode WITH (FORCE)" > /dev/null; rm -f "$WORK/live.pgdump" "$WORK/prev.pgdump" "$WORK/prev.pgdump.gz"
  fi

  # 8. the way back: the installer's own rollback, which restores the copy that upgrade took
  SRC_CUR=$srcnew
  step "ROLLBACK (installer: rollback)"
  ( set -x; inst_in "$srcnew" rollback ) > "$WORK/rollback.log" 2>&1; step "rollback rc=$?"; tail -3 "$WORK/rollback.log" | cut -c1-200
  wait_ready || step "1.4.0 not ready after rollback"
  SRC_CUR=$src140
  local dump_after; dump_after=$(plain_dump "$WORK/dump-140-after.sql")
  # pg_dump 18 writes a random restrict token into every dump, and a CHECK that was restored from a dump is stored with flatter parentheses than the one the
  # migration created (same meaning, different text). Both are properties of pg_dump and pg_restore, not of the product, so the comparison names them:
  # the raw dump is compared first; if it differs, it must be equal after dropping the token lines and the parentheses of CHECK lines, and nothing else may differ.
  norm() { grep -Ev '^.(un)?restrict ' "$1" | sed '/CHECK/ s/[()]//g'; }
  local raw_diff; raw_diff=$(diff "$WORK/dump-140-before.sql" "$WORK/dump-140-after.sql" | grep -c '^[<>]' || true)
  if [ "$dump_after" = "$dump_before" ]; then step "ROLLBACK dump byte-for-byte identical to the dump before the upgrade (sha256 equal, bytes=$(wc -c < "$WORK/dump-140-after.sql"))"
  elif [ "$(norm "$WORK/dump-140-before.sql" | sha256sum)" = "$(norm "$WORK/dump-140-after.sql" | sha256sum)" ]; then step "ROLLBACK dump equal to the dump before the upgrade except the pg_dump restrict token and the parentheses of CHECK constraints (raw differing lines=$raw_diff; every data row identical)"
  else step "ROLLBACK FAIL dump differs beyond the restrict token and CHECK parentheses (raw differing lines=$raw_diff)"; REPORT_FAIL=$((REPORT_FAIL+1)); fi
  fp "$(image_of 1.4.0)" cmp2 compare /art/baseline-140.json /art/compare-rollback.json | tee "$WORK/compare-rollback.log"
  step "version after rollback: $(served_version)"
  step "REPORT_FAIL=$REPORT_FAIL"
}
