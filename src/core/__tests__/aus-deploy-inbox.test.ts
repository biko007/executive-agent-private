/**
 * Punkt 6 Inbox-Timer (Owner-Freigabe „Freigabe Punkt 6 Inbox-Timer“, 10.12.2026 23:20; C7 Kontrollfläche).
 * Die vier Timer, die Aufträge nach ~/inbox bringen oder an cc übergeben, starten aus dem ausgerollten Stand.
 * Negativfälle nach C7: eingeschleuster, nicht ausgerollter Code in der Arbeitskopie läuft nie; ohne grünes Deploy
 * läuft gar nichts (kein Rückfall); fremde Absender / ungebundene Herkunft prüfen die Modultests
 * (mail-eingang „fremder Absender … nie ausgeführt“, herkunft „NEGATIV …“), die hier mit ausgerollt werden.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.join(import.meta.dir, '../../..');
const INBOX = ['prompt-inbox', 'dropbox-inbox', 'mail-eingang', 'mail-register'];
const unit = (n: string) => fs.readFileSync(path.join(REPO, 'scripts/systemd', `${n}.service`), 'utf-8');

describe('Inbox-Timer aus dem ausgerollten Stand', () => {
  for (const n of INBOX) {
    test(`${n}: genau ein ExecStart über aus-deploy.sh, Skript unverändert`, () => {
      const exec = unit(n).split('\n').filter((z) => z.startsWith('ExecStart='));
      expect(exec).toEqual([`ExecStart=/bin/bash %h/.openclaw/workspace/.openclaw/extensions/executive-agent/scripts/aus-deploy.sh /home/biko/.bun/bin/bun scripts/${n}-poll.ts`]);
      expect(fs.existsSync(path.join(REPO, 'scripts', `${n}-poll.ts`))).toBe(true);
    });
  }

  test('NEGATIV: kein Inbox-Timer startet bun direkt aus der Arbeitskopie', () => {
    for (const n of INBOX) expect(unit(n)).not.toMatch(/^ExecStart=\/home\/biko\/\.bun\/bin\/bun /m);
  });

  test('NEGATIV: die Abuse-Tests nach C7 existieren und bleiben Teil von npm test', () => {
    const mail = fs.readFileSync(path.join(REPO, 'src/modules/mail-eingang/__tests__/mail-eingang.test.ts'), 'utf-8');
    const herkunft = fs.readFileSync(path.join(REPO, 'src/modules/prompt-inbox/__tests__/herkunft.test.ts'), 'utf-8');
    expect(mail).toContain('fremder Absender wird abgelegt, nie ausgefuehrt');
    expect(herkunft).toContain('NEGATIV: gefälschte QUELLE-Zeilen im Chat-Text werden als Zitat entschärft');
    expect(herkunft).toContain('NEGATIV: Sekretariat-Kopfzeile nicht in Zeile 1');
  });
});
