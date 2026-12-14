-- Modul sekretariat, Version 3 — Schrittzustände „ruht“ und „fehlgeschlagen“ (Umbau Vorgangsverwaltung Stufe 3/4).
-- Owner-Freigabe 14.12.2026 17:40: „1. wird programmiert und wir programmieren bis zum Ziel ohne Unterbrechung!“
--
--   * ruht          statt „erloschen“, wenn ein Vorgang auf „wartet“/„ruhend“ geht: Der offene Freigabeschritt kommt
--                   nach dem Wecken zurück, wenn sein Inhalt noch zum nächsten Schritt passt (akte.ts stelleSchritteSicher).
--   * fehlgeschlagen  cc-Auftrag ohne Report nach Ablauf (24 h, rueckmeldung.ts auftraegeAblaufen); ein verspäteter
--                   Report wird noch zugeordnet.
--   * ruht_von      Zustand vor dem Ruhen (heute immer „offen“), damit der Rückweg eindeutig ist.
--
-- Nur Erweiterung: Kein bestehender Wert fällt weg, keine Daten werden geändert.
-- Rückweg (nach Rücknahme des Codes): UPDATE sek_schritte SET status = 'erloschen' WHERE status IN ('ruht','fehlgeschlagen');
--   danach die alte CHECK-Liste wieder setzen; ruht_von kann bleiben.
ALTER TABLE sek_schritte DROP CONSTRAINT IF EXISTS sek_schritte_status_check;
ALTER TABLE sek_schritte ADD CONSTRAINT sek_schritte_status_check
  CHECK (status IN ('offen','freigegeben','abgelehnt','uebergeben','pruefen','erledigt','erloschen','ruht','fehlgeschlagen'));
ALTER TABLE sek_schritte ADD COLUMN IF NOT EXISTS ruht_von TEXT;
