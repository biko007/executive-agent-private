import { describe, expect, test } from 'bun:test';
import {
  archivAlter, dateienBewerten, gesamt, istMedienpfad, istProbeDatenbank, objekteVergleichen,
  tabellenEingespielt, zeilenBewerten, type Dateivergleich,
} from '../logik.js';

const leer: Dateivergleich = { imArchiv: 10, gleich: 10, spaeterGeaendert: 0, seitherWeg: 0, abweichend: [], fehlen: [], neuNachSicherung: 0 };

describe('Wiederherstellungstest Bewertung', () => {
  test('Archiv älter als 36 h ist ein Fehler', () => {
    const jetzt = new Date('2027-01-02T05:00:00Z');
    expect(archivAlter(new Date('2027-01-02T03:03:00Z'), jetzt).status).toBe('ok');
    expect(archivAlter(new Date('2026-12-31T03:03:00Z'), jetzt).status).toBe('fehler');
    expect(archivAlter(new Date('kaputt'), jetzt).status).toBe('fehler');
  });

  test('jede Tabelle aus dem Dump muss eingespielt sein', () => {
    expect(tabellenEingespielt(96, 96).status).toBe('ok');
    expect(tabellenEingespielt(96, 95).status).toBe('fehler');
    expect(tabellenEingespielt(3, 3).status).toBe('fehler');
  });

  test('Objektabweichung zum Betrieb ist Hinweis, kein Fehler', () => {
    expect(objekteVergleichen({ tab: 96, idx: 261 }, { tab: 96, idx: 261 }).status).toBe('ok');
    const b = objekteVergleichen({ tab: 97, idx: 261 }, { tab: 96, idx: 261 });
    expect(b.status).toBe('hinweis');
    expect(b.text).toContain('tab 97/96');
  });

  test('neue Zeilen mit Zeitstempel nach der Sicherung sind erklärt', () => {
    const r = zeilenBewerten([
      { tabelle: 'a', betrieb: 10, sicherung: 10, neuerAlsSicherung: 0 },
      { tabelle: 'b', betrieb: 15, sicherung: 10, neuerAlsSicherung: 5 },
      { tabelle: 'c', betrieb: 12, sicherung: 10, neuerAlsSicherung: 40 },
    ]);
    expect(r.status).toBe('ok');
    expect(r.erklaert).toEqual(['b +5', 'c +2']);
    expect(r.betrieb - r.sicherung).toBe(7);
  });

  test('Unerklärtes und Gelöschtes sind Hinweise', () => {
    const r = zeilenBewerten([
      { tabelle: 'ohne_zeit', betrieb: 5, sicherung: 3, neuerAlsSicherung: null },
      { tabelle: 'zu_wenig', betrieb: 9, sicherung: 3, neuerAlsSicherung: 2 },
      { tabelle: 'insights', betrieb: 53, sicherung: 60, neuerAlsSicherung: 0 },
    ]);
    expect(r.status).toBe('hinweis');
    expect(r.unerklaert).toHaveLength(2);
    expect(r.weniger).toEqual(['insights 7']);
  });

  test('fehlende oder abweichende Dateien sind ein Fehler', () => {
    expect(dateienBewerten(leer).status).toBe('ok');
    expect(dateienBewerten({ ...leer, abweichend: ['./x.json'] }).status).toBe('fehler');
    expect(dateienBewerten({ ...leer, fehlen: ['./y.json'] }).status).toBe('fehler');
    expect(dateienBewerten({ ...leer, imArchiv: 0 }).status).toBe('fehler');
    expect(dateienBewerten({ ...leer, seitherWeg: 2 }).status).toBe('hinweis');
  });

  test('Medienordner wie in der Tagessicherung ausgenommen', () => {
    expect(istMedienpfad('instagram/images/a.jpg')).toBe(true);
    expect(istMedienpfad('submissions/x/media/b.mp4')).toBe(true);
    expect(istMedienpfad('sekretariat/vorgaenge.json')).toBe(false);
    expect(istMedienpfad('imagesammlung/a.json')).toBe(false);
  });

  test('nur Probe-Datenbanken dürfen angelegt und entfernt werden', () => {
    expect(istProbeDatenbank('openclaw_wiederherstellung_probe')).toBe(true);
    expect(istProbeDatenbank('n8n_wiederherstellung_probe')).toBe(true);
    expect(istProbeDatenbank('openclaw_core')).toBe(false);
    expect(istProbeDatenbank('n8n')).toBe(false);
    expect(istProbeDatenbank('openclaw_core; x_wiederherstellung_probe')).toBe(false);
  });

  test('Gesamtstatus: Fehler vor Hinweis vor ok', () => {
    expect(gesamt(['ok', 'ok'])).toBe('ok');
    expect(gesamt(['ok', 'hinweis'])).toBe('hinweis');
    expect(gesamt(['hinweis', 'fehler', 'ok'])).toBe('fehler');
  });
});
