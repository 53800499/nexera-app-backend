import * as fs from 'fs';
import * as path from 'path';
import { InternalServerErrorException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import {
  EntiteMetadata,
  NoteAnnexeComputed,
  NoteListeStatus,
  PosteBilanComputed,
  PosteResultatComputed,
  PosteTftComputed,
  SmtComputedData,
} from './etats-financiers-calculator';

export interface BuildExcelSnInput {
  entite: EntiteMetadata;
  postesBilan: PosteBilanComputed[];
  postesResultat: PosteResultatComputed[];
  fluxTresorerie: PosteTftComputed[];
  listeNotes: NoteListeStatus[];
  notesAnnexes: NoteAnnexeComputed[];
  masquerRubriquesNulles?: boolean;
}

export interface BuildExcelSmtInput {
  entite: EntiteMetadata;
  smtData: SmtComputedData;
  listeNotes: NoteListeStatus[];
  masquerRubriquesNulles?: boolean;
}

function resolveTemplatePath(fileName: string): string {
  const candidates = [
    path.join(__dirname, 'templates', fileName),
    path.join(process.cwd(), 'src', 'modules', 'comptabilite', 'etats-financiers', 'templates', fileName),
    path.join(process.cwd(), 'assets', 'etats-financiers', fileName),
    path.join(process.cwd(), 'dist', 'assets', 'etats-financiers', fileName),
    path.join(process.cwd(), 'dist', 'modules', 'comptabilite', 'etats-financiers', 'templates', fileName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new InternalServerErrorException(
    `Modèle Excel officiel introuvable (${fileName}). Vérifiez la présence des templates dans back-end/assets/etats-financiers.`,
  );
}

function cellText(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text).join('');
    }
    if ('text' in v && typeof v.text === 'string') return v.text;
    if ('result' in v && v.result !== undefined) return String(v.result);
    return '';
  }
  return String(v);
}

function setNum(ws: ExcelJS.Worksheet, addr: string, val: number | null | undefined) {
  const cell = ws.getCell(addr);
  cell.value = val === null || val === undefined ? 0 : Math.round(Number(val) * 100) / 100;
}

function fillCommonHeaders(ws: ExcelJS.Worksheet, entite: EntiteMetadata) {
  const ident = entite.ifu || entite.rccm || 'Non renseigné';
  for (let r = 2; r <= 7; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= 16; c++) {
      const cell = row.getCell(c);
      const txt = cellText(cell);
      if (!txt) continue;

      if (
        (txt.includes('Désignation') || txt.includes('Désigantion')) &&
        (txt.includes('Exercice clos') || txt.includes('Execice clos'))
      ) {
        cell.value = `Désignation entité : ${entite.nom}          Exercice clos le ${entite.exerciceClos}`;
        continue;
      }
      if (
        (txt.includes("Numéro d'identification") ||
          txt.includes("Numero d'identification") ||
          txt.includes("Numéro d'indentification")) &&
        txt.includes('Durée')
      ) {
        cell.value = `Numéro d'identification : ${ident}          Durée (en mois) : ${entite.dureeMois}`;
        continue;
      }

      if (txt.includes('Désignation') || txt.includes('Désigantion')) {
        cell.value = `Désignation entité : ${entite.nom}`;
      } else if (
        txt.includes("Numéro d'identification") ||
        txt.includes("Numero d'identification") ||
        txt.includes("Numéro d'indentification")
      ) {
        cell.value = `Numéro d'identification : ${ident}`;
      } else if (txt.includes('Exercice clos') || txt.includes('Execice clos')) {
        cell.value = `Exercice clos le ${entite.exerciceClos}`;
      } else if (txt.includes('Durée (en mois)')) {
        cell.value = `Durée (en mois) : ${entite.dureeMois}`;
      } else if (txt.includes('AU 31 DECEMBRE')) {
        cell.value = txt
          .replace(/AU 31 DECEMBRE[\s….]*N?$/i, `AU 31 DECEMBRE ${entite.anneeN}`)
          .replace(/…+[.]*/g, ` ${entite.anneeN}`);
      }
    }
  }
}

function pctDecimal(n: number, n1: number): string | number {
  if (!n1 || Math.abs(n1) < 0.01) return '-';
  return Math.round(((n - n1) / Math.abs(n1)) * 1000) / 10;
}

export class EtatsFinanciersExcelBuilder {
  static async buildSNWorkbook(input: BuildExcelSnInput): Promise<Buffer> {
    const tplPath = resolveTemplatePath('etats-financiers-sn.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(tplPath);

    const { entite, postesBilan, postesResultat, fluxTresorerie, listeNotes, notesAnnexes, masquerRubriquesNulles } = input;
    const actifRows = postesBilan.filter((p) => p.section === 'ACTIF');
    const passifRows = postesBilan.filter((p) => p.section === 'PASSIF');

    // En-têtes globaux sur toutes les feuilles (sauf CODE et TC_*)
    for (const ws of wb.worksheets) {
      if (ws.name === 'CODE') continue;
      fillCommonHeaders(ws, entite);
    }

    // 1. BILAN (Paysage)
    const wsBilan = wb.getWorksheet('BILAN');
    if (wsBilan) {
      const passifByRow = new Map(passifRows.map((p) => [p.row, p]));
      for (const a of actifRows) {
        setNum(wsBilan, `E${a.row}`, a.brutN);
        setNum(wsBilan, `F${a.row}`, a.amortProvN);
        setNum(wsBilan, `G${a.row}`, a.netN);
        setNum(wsBilan, `H${a.row}`, a.netN1);

        const p = passifByRow.get(a.row);
        if (p) {
          setNum(wsBilan, `L${p.row}`, p.netN);
          setNum(wsBilan, `M${p.row}`, p.netN1);
        }

        if (masquerRubriquesNulles && !a.isTotal && !a.isSectionHeader) {
          const actifZero = a.brutN === 0 && a.amortProvN === 0 && a.netN === 0 && a.netN1 === 0;
          const passifZero = !p || (!p.isTotal && p.netN === 0 && p.netN1 === 0);
          if (actifZero && passifZero) {
            wsBilan.getRow(a.row).hidden = true;
          }
        }
      }
    }

    // 2. ACTIF
    const wsActif = wb.getWorksheet('ACTIF');
    if (wsActif) {
      for (const a of actifRows) {
        setNum(wsActif, `E${a.row}`, a.brutN);
        setNum(wsActif, `F${a.row}`, a.amortProvN);
        setNum(wsActif, `G${a.row}`, a.netN);
        setNum(wsActif, `H${a.row}`, a.netN1);
        if (
          masquerRubriquesNulles &&
          !a.isTotal &&
          !a.isSectionHeader &&
          a.brutN === 0 &&
          a.amortProvN === 0 &&
          a.netN === 0 &&
          a.netN1 === 0
        ) {
          wsActif.getRow(a.row).hidden = true;
        }
      }
    }

    // 3. PASSIF
    const wsPassif = wb.getWorksheet('PASSIF');
    if (wsPassif) {
      for (const p of passifRows) {
        setNum(wsPassif, `E${p.row}`, p.netN);
        setNum(wsPassif, `F${p.row}`, p.netN1);
        if (masquerRubriquesNulles && !p.isTotal && p.netN === 0 && p.netN1 === 0) {
          wsPassif.getRow(p.row).hidden = true;
        }
      }
    }

    // 4. RESULTAT
    const wsResultat = wb.getWorksheet('RESULTAT');
    if (wsResultat) {
      for (const r of postesResultat) {
        setNum(wsResultat, `F${r.row}`, r.netN);
        setNum(wsResultat, `G${r.row}`, r.netN1);
        if (masquerRubriquesNulles && !r.isTotal && r.netN === 0 && r.netN1 === 0) {
          wsResultat.getRow(r.row).hidden = true;
        }
      }
    }

    // 5. TFT
    const wsTft = wb.getWorksheet('TFT');
    if (wsTft) {
      for (const t of fluxTresorerie) {
        setNum(wsTft, `F${t.row}`, t.montantN);
        setNum(wsTft, `G${t.row}`, t.montantN1);
      }
    }

    // 6. Liste des notes (attention à l'espace final dans le nom officiel)
    const wsListeNotes = wb.getWorksheet('Liste des notes ') || wb.getWorksheet('Liste des notes');
    if (wsListeNotes) {
      for (const n of listeNotes) {
        wsListeNotes.getCell(`D${n.row}`).value = n.applicable ? 'X' : '';
        wsListeNotes.getCell(`E${n.row}`).value = n.applicable ? '' : 'X';
      }
    }

    // 7. Notes annexes détaillées (Notes 1..36)
    const noteMap = new Map(notesAnnexes.map((n) => [n.numeroNote, n.contenuJson]));

    // Helper pour notes simples 3 colonnes (Année N, Année N-1, Var %)
    const fillSimpleTable = (
      sheetName: string,
      colN: string,
      colN1: string,
      colVarPct: string | null,
      rowMap: Array<{ row: number; valN: number; valN1: number }>,
      colVarAbs?: string,
    ) => {
      const ws = wb.getWorksheet(sheetName);
      if (!ws) return;
      for (const item of rowMap) {
        setNum(ws, `${colN}${item.row}`, item.valN);
        setNum(ws, `${colN1}${item.row}`, item.valN1);
        if (colVarAbs) {
          setNum(ws, `${colVarAbs}${item.row}`, item.valN - item.valN1);
        }
        if (colVarPct) {
          ws.getCell(`${colVarPct}${item.row}`).value = pctDecimal(item.valN, item.valN1);
        }
      }
    };

    // Note 1 (Dettes garanties par des sûretés réelles)
    const n1 = wb.getWorksheet('Note 1');
    const c1 = noteMap.get('Note 1');
    if (n1 && c1?.lignes) {
      const r1 = [13, 14, 15, 16, 23, 27, 29, 30, 31];
      c1.lignes.forEach((l: any, idx: number) => {
        if (r1[idx]) setNum(n1, `D${r1[idx]}`, l.anneeN);
      });
      const st1 = (c1.lignes.slice(0, 4) as any[]).reduce((s, l) => s + (l.anneeN || 0), 0);
      const st2 = c1.lignes[4]?.anneeN || 0;
      const st3 = (c1.lignes.slice(5) as any[]).reduce((s, l) => s + (l.anneeN || 0), 0);
      setNum(n1, 'D17', st1);
      setNum(n1, 'D24', st2);
      setNum(n1, 'D35', st3);
      setNum(n1, 'D36', st1 + st2 + st3);
    }

    // Note 2 (textes obligatoires)
    const n2 = wb.getWorksheet('Note 2');
    const c2 = noteMap.get('Note 2');
    if (n2 && c2) {
      n2.getCell('B10').value = c2.declarationConformite || '';
      n2.getCell('B16').value = c2.reglesMethodes || '';
      n2.getCell('B22').value = c2.derogations || '';
    }

    // Note 3A (Immobilisation brute)
    const n3a = wb.getWorksheet('Note 3A');
    const c3a = noteMap.get('Note 3A');
    if (n3a && c3a?.lignes) {
      const rowByRef: Record<string, number> = {
        AE: 12, AF: 13, AG: 14, AH: 15, AJ: 17, AK: 19, AL: 21, AM: 22, AN: 23, AP: 26, AR: 28, AS: 29,
      };
      let totOuv = 0, totAcq = 0, totCes = 0, totClo = 0;
      for (const l of c3a.lignes) {
        const r = rowByRef[l.ref];
        if (!r) continue;
        setNum(n3a, `C${r}`, l.ouverture);
        setNum(n3a, `D${r}`, l.acquisitions);
        setNum(n3a, `G${r}`, l.cessions);
        setNum(n3a, `I${r}`, l.cloture);
        totOuv += l.ouverture || 0;
        totAcq += l.acquisitions || 0;
        totCes += l.cessions || 0;
        totClo += l.cloture || 0;
      }
      setNum(n3a, 'C30', totOuv);
      setNum(n3a, 'D30', totAcq);
      setNum(n3a, 'G30', totCes);
      setNum(n3a, 'I30', totClo);
    }

    // Note 3B (Location-acquisition si dettes compte 17)
    const n3b = wb.getWorksheet('Note 3B');
    const dette17 = (postesBilan.find((p) => p.ref === 'DB')?.netN || 0);
    if (n3b && dette17 > 0) {
      setNum(n3b, 'J22', dette17);
    }

    // Note 3C (Amortissements)
    const n3c = wb.getWorksheet('Note 3C');
    const c3c = noteMap.get('Note 3C');
    if (n3c && c3c?.lignes) {
      const rowByRef: Record<string, number> = {
        AE: 11, AF: 12, AG: 13, AH: 14, AJ: 16, AK: 18, AL: 20, AM: 21, AN: 22,
      };
      let totOuv = 0, totDot = 0, totDim = 0, totClo = 0;
      let incOuv = 0, incDot = 0, incDim = 0, incClo = 0;
      let corOuv = 0, corDot = 0, corDim = 0, corClo = 0;
      for (const l of c3c.lignes) {
        const r = rowByRef[l.ref];
        if (!r) continue;
        setNum(n3c, `C${r}`, l.ouverture);
        setNum(n3c, `D${r}`, l.dotations);
        setNum(n3c, `E${r}`, l.diminutions);
        setNum(n3c, `F${r}`, l.cloture);
        if (['AE', 'AF', 'AG', 'AH'].includes(l.ref)) {
          incOuv += l.ouverture || 0; incDot += l.dotations || 0; incDim += l.diminutions || 0; incClo += l.cloture || 0;
        } else {
          corOuv += l.ouverture || 0; corDot += l.dotations || 0; corDim += l.diminutions || 0; corClo += l.cloture || 0;
        }
        totOuv += l.ouverture || 0;
        totDot += l.dotations || 0;
        totDim += l.diminutions || 0;
        totClo += l.cloture || 0;
      }
      setNum(n3c, 'C15', incOuv); setNum(n3c, 'D15', incDot); setNum(n3c, 'E15', incDim); setNum(n3c, 'F15', incClo);
      setNum(n3c, 'C23', corOuv); setNum(n3c, 'D23', corDot); setNum(n3c, 'E23', corDim); setNum(n3c, 'F23', corClo);
      setNum(n3c, 'C25', totOuv); setNum(n3c, 'D25', totDot); setNum(n3c, 'E25', totDim); setNum(n3c, 'F25', totClo);
    }

    // Note 3D (Plus-values et moins-values de cession)
    const n3d = wb.getWorksheet('Note 3D');
    const c3d = noteMap.get('Note 3D');
    if (n3d && c3d?.lignes) {
      const rows3d = [14, 20, 23]; // Sous-totaux Incorp, Corp, Fin
      let tVnc = 0, tPrix = 0, tPm = 0;
      c3d.lignes.forEach((l: any, idx: number) => {
        const r = rows3d[idx];
        if (!r) return;
        setNum(n3d, `C${r}`, l.vnc || 0);
        setNum(n3d, `D${r}`, 0);
        setNum(n3d, `E${r}`, l.vnc || 0);
        setNum(n3d, `F${r}`, l.prixCession || 0);
        setNum(n3d, `G${r}`, l.plusMoinsValue || 0);
        tVnc += l.vnc || 0;
        tPrix += l.prixCession || 0;
        tPm += l.plusMoinsValue || 0;
      });
      setNum(n3d, 'C25', tVnc);
      setNum(n3d, 'D25', 0);
      setNum(n3d, 'E25', tVnc);
      setNum(n3d, 'F25', tPrix);
      setNum(n3d, 'G25', tPm);
    }

    // Helper générique depuis notes lignes
    const fromLignes = (noteKey: string, rowIndices: number[], arrayKey = 'lignes') => {
      const content = noteMap.get(noteKey);
      const arr = content?.[arrayKey] || [];
      return rowIndices.map((row, idx) => ({
        row,
        valN: arr[idx]?.anneeN || 0,
        valN1: arr[idx]?.anneeN1 || 0,
      }));
    };

    const sumNoteRows = (noteKey: string, arrayKey = 'lignes', sliceStart = 0, sliceEnd?: number) => {
      const arr: any[] = (noteMap.get(noteKey)?.[arrayKey] || []).slice(sliceStart, sliceEnd);
      return {
        valN: arr.reduce((s, l) => s + (l.anneeN || 0), 0),
        valN1: arr.reduce((s, l) => s + (l.anneeN1 || 0), 0),
      };
    };

    fillSimpleTable('Note 4', 'E', 'F', 'G', [
      ...fromLignes('Note 4', [13, 14, 15, 16, 17, 18, 19]),
      { row: 20, ...sumNoteRows('Note 4') },
      { row: 24, valN: noteMap.get('Note 4')?.totalNetN || 0, valN1: noteMap.get('Note 4')?.totalNetN1 || 0 },
    ]);
    fillSimpleTable('Note 5', 'C', 'D', 'E', [
      ...fromLignes('Note 5', [10, 11, 13], 'actifHao'),
      { row: 12, ...sumNoteRows('Note 5', 'actifHao', 0, 2) },
      { row: 15, valN: postesBilan.find((p) => p.ref === 'BA')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'BA')?.netN1 || 0 },
      ...fromLignes('Note 5', [25, 26, 28], 'dettesHao'),
      { row: 30, ...sumNoteRows('Note 5', 'dettesHao') },
    ]);
    fillSimpleTable('Note 6', 'C', 'D', 'E', [
      ...fromLignes('Note 6', [10, 11, 12, 13, 14, 15, 16, 17, 20]),
      { row: 18, ...sumNoteRows('Note 6', 'lignes', 0, 8) },
      { row: 22, valN: noteMap.get('Note 6')?.totalNetN || 0, valN1: noteMap.get('Note 6')?.totalNetN1 || 0 },
    ]);
    const n6 = wb.getWorksheet('Note 6');
    const inv6 = noteMap.get('Note 6')?.inventaireStock;
    if (n6 && inv6?.dateInventaire) {
      n6.getCell('B26').value = `Inventaire physique validé le ${inv6.dateInventaire} (Session ${inv6.numeroSession}${inv6.entrepot ? ` — ${inv6.entrepot}` : ''}).`;
    }

    fillSimpleTable('Note 7', 'C', 'D', 'E', [
      ...fromLignes('Note 7', [10, 11, 16, 17, 20, 24]),
      { row: 18, ...sumNoteRows('Note 7', 'lignes', 0, 4) },
      { row: 22, valN: noteMap.get('Note 7')?.totalNetN || 0, valN1: noteMap.get('Note 7')?.totalNetN1 || 0 },
      { row: 27, ...sumNoteRows('Note 7', 'lignes', 5, 6) },
    ]);
    const n7 = wb.getWorksheet('Note 7');
    const ech7 = noteMap.get('Note 7')?.echeances;
    if (n7 && ech7) {
      setNum(n7, 'F10', ech7.unAnAuPlus || 0);
      setNum(n7, 'G10', ech7.unADeuxAns || 0);
      setNum(n7, 'H10', ech7.plusDeDeuxAns || 0);
      setNum(n7, 'F18', ech7.unAnAuPlus || 0);
      setNum(n7, 'G18', ech7.unADeuxAns || 0);
      setNum(n7, 'H18', ech7.plusDeDeuxAns || 0);
    }
    fillSimpleTable('Note 8', 'C', 'D', 'E', [
      ...fromLignes('Note 8', [10, 11, 12, 13, 14, 16]),
      { row: 20, ...sumNoteRows('Note 8') },
      { row: 24, valN: noteMap.get('Note 8')?.totalNetN || 0, valN1: noteMap.get('Note 8')?.totalNetN1 || 0 },
    ]);
    fillSimpleTable('Note 9', 'C', 'D', 'E', [
      ...fromLignes('Note 9', [10, 11, 12, 16, 18]),
      { row: 17, ...sumNoteRows('Note 9', 'lignes', 0, 4) },
      { row: 20, valN: postesBilan.find((p) => p.ref === 'BQ')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'BQ')?.netN1 || 0 },
    ]);
    fillSimpleTable('Note 10', 'C', 'D', 'E', [
      ...fromLignes('Note 10', [10, 11, 12, 13, 14, 15, 17]),
      { row: 16, ...sumNoteRows('Note 10', 'lignes', 0, 6) },
      { row: 19, valN: postesBilan.find((p) => p.ref === 'BR')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'BR')?.netN1 || 0 },
    ]);
    fillSimpleTable('Note 11', 'C', 'D', 'E', [
      ...fromLignes('Note 11', [10, 11, 12, 15, 19, 20, 21]),
      { row: 22, ...sumNoteRows('Note 11') },
      { row: 25, valN: postesBilan.find((p) => p.ref === 'BS')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'BS')?.netN1 || 0 },
    ]);
    const n11 = wb.getWorksheet('Note 11');
    const rap11 = noteMap.get('Note 11')?.rapprochementBancaire;
    if (n11 && rap11?.dateDernierReleve) {
      n11.getCell('B27').value = `Commentaire : Dernier relevé bancaire au ${rap11.dateDernierReleve}${rap11.journalLibelle ? ` (${rap11.journalLibelle})` : ''}.`;
    }

    // Note 12 (Ecarts de conversion & Transferts de charges)
    const n12 = wb.getWorksheet('Note 12');
    const c12 = noteMap.get('Note 12');
    if (n12 && c12?.lignes) {
      if ((c12.lignes[0]?.anneeN || 0) > 0) {
        n12.getCell('C11').value = entite.devise;
        setNum(n12, 'G11', c12.lignes[0]?.anneeN || 0);
      }
      if ((c12.lignes[1]?.anneeN || 0) > 0) {
        n12.getCell('C14').value = entite.devise;
        setNum(n12, 'G14', c12.lignes[1]?.anneeN || 0);
      }
      setNum(n12, 'E27', c12.lignes[2]?.anneeN || 0);
      setNum(n12, 'F27', c12.lignes[2]?.anneeN1 || 0);
      n12.getCell('G27').value = pctDecimal(c12.lignes[2]?.anneeN || 0, c12.lignes[2]?.anneeN1 || 0);
      setNum(n12, 'E31', c12.lignes[3]?.anneeN || 0);
      setNum(n12, 'F31', c12.lignes[3]?.anneeN1 || 0);
      n12.getCell('G31').value = pctDecimal(c12.lignes[3]?.anneeN || 0, c12.lignes[3]?.anneeN1 || 0);
    }

    // Note 13 (Capital)
    const n13 = wb.getWorksheet('Note 13');
    const c13 = noteMap.get('Note 13');
    if (n13 && c13?.lignes) {
      n13.getCell('B10').value = 'Actionnaires / Associés';
      n13.getCell('C10').value = entite.paysCode;
      n13.getCell('D10').value = 'Ordinaires';
      setNum(n13, 'F10', c13.lignes[0]?.anneeN || 0);
      setNum(n13, 'F18', c13.lignes[1]?.anneeN || 0);
      setNum(n13, 'F19', c13.totalCapitalNet || 0);
    }

    fillSimpleTable('Note 14', 'C', 'D', null, [
      ...fromLignes('Note 14', [11, 17, 24, 26]),
      { row: 15, ...sumNoteRows('Note 14', 'lignes', 0, 1) },
      { row: 22, ...sumNoteRows('Note 14', 'lignes', 1, 2) },
    ], 'E');
    fillSimpleTable('Note 15A', 'D', 'E', 'G', [
      ...fromLignes('Note 15A', [18, 27]),
      { row: 29, ...sumNoteRows('Note 15A') },
    ], 'F');
    fillSimpleTable('Note 16A', 'C', 'D', 'F', [
      ...fromLignes('Note 16A', [9, 10, 13, 21, 28]),
      { row: 19, valN: postesBilan.find((p) => p.ref === 'DA')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DA')?.netN1 || 0 },
      { row: 26, valN: postesBilan.find((p) => p.ref === 'DB')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DB')?.netN1 || 0 },
      { row: 41, valN: postesBilan.find((p) => p.ref === 'DC')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DC')?.netN1 || 0 },
    ], 'E');

    // Note 16C (Actifs et passifs éventuels)
    const n16c = wb.getWorksheet('Note 16C');
    const c16c = noteMap.get('Note 16C');
    if (n16c && c16c?.lignes?.[0]) {
      setNum(n16c, 'C15', c16c.lignes[0].anneeN || 0);
      setNum(n16c, 'D15', c16c.lignes[0].anneeN1 || 0);
    }

    fillSimpleTable('Note 17', 'C', 'D', 'E', [
      ...fromLignes('Note 17', [10, 11, 13, 17]),
      { row: 15, valN: postesBilan.find((p) => p.ref === 'DJ')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DJ')?.netN1 || 0 },
      { row: 20, valN: postesBilan.find((p) => p.ref === 'BH')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'BH')?.netN1 || 0 },
    ]);
    const n17 = wb.getWorksheet('Note 17');
    const ech17 = noteMap.get('Note 17')?.echeances;
    if (n17 && ech17) {
      setNum(n17, 'F15', ech17.unAnAuPlus || 0);
      setNum(n17, 'G15', ech17.unADeuxAns || 0);
      setNum(n17, 'H15', ech17.plusDeDeuxAns || 0);
    }
    fillSimpleTable('Note 18', 'C', 'D', 'F', [
      ...fromLignes('Note 18', [11, 12, 13, 18, 20, 21]),
      { row: 16, ...sumNoteRows('Note 18', 'lignes', 0, 3) },
      { row: 23, ...sumNoteRows('Note 18', 'lignes', 3, 6) },
      { row: 25, valN: postesBilan.find((p) => p.ref === 'DK')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DK')?.netN1 || 0 },
    ], 'E');
    fillSimpleTable('Note 19', 'C', 'D', 'F', [
      ...fromLignes('Note 19', [13, 25, 35]),
      { row: 17, ...sumNoteRows('Note 19', 'lignes', 0, 1) },
      { row: 26, ...sumNoteRows('Note 19', 'lignes', 1, 2) },
      { row: 33, valN: postesBilan.find((p) => p.ref === 'DM')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DM')?.netN1 || 0 },
    ], 'E');
    fillSimpleTable('Note 20', 'C', 'D', 'E', [
      ...fromLignes('Note 20', [10, 14]),
      { row: 12, valN: postesBilan.find((p) => p.ref === 'DQ')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DQ')?.netN1 || 0 },
      { row: 19, valN: postesBilan.find((p) => p.ref === 'DR')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DR')?.netN1 || 0 },
      { row: 21, valN: postesBilan.find((p) => p.ref === 'DT')?.netN || 0, valN1: postesBilan.find((p) => p.ref === 'DT')?.netN1 || 0 },
    ]);
    fillSimpleTable('Note 21', 'C', 'D', 'E', [
      ...fromLignes('Note 21', [14, 20, 26, 28, 33, 34, 35]),
      { row: 31, valN: noteMap.get('Note 21')?.chiffreAffairesN || 0, valN1: noteMap.get('Note 21')?.chiffreAffairesN1 || 0 },
      { row: 36, ...sumNoteRows('Note 21', 'lignes', 4, 7) },
      { row: 38, ...sumNoteRows('Note 21') },
    ]);
    fillSimpleTable('Note 22', 'C', 'D', 'E', [
      ...fromLignes('Note 22', [13, 18, 20, 31]),
      { row: 34, ...sumNoteRows('Note 22', 'lignes', 2, 4) },
    ]);
    fillSimpleTable('Note 23', 'C', 'D', 'E', [
      ...fromLignes('Note 23', [10, 11, 12, 14]),
      { row: 16, ...sumNoteRows('Note 23') },
    ]);
    fillSimpleTable('Note 24', 'C', 'D', 'E', [
      ...fromLignes('Note 24', [10, 11, 12, 13, 14, 16, 18, 23]),
      { row: 25, ...sumNoteRows('Note 24') },
    ]);
    fillSimpleTable('Note 25', 'C', 'D', 'E', [
      ...fromLignes('Note 25', [10, 11, 12, 13, 14]),
      { row: 16, ...sumNoteRows('Note 25') },
    ]);
    fillSimpleTable('Note 26', 'G', 'H', 'I', [
      ...fromLignes('Note 26', [11, 13, 19]),
      { row: 23, ...sumNoteRows('Note 26') },
    ]);
    fillSimpleTable('Note 27A', 'F', 'G', 'H', [
      ...fromLignes('Note 27A', [11, 12, 13, 15]),
      { row: 18, ...sumNoteRows('Note 27A') },
    ]);

    // Note 28 (Provisions et dépréciations inscrites au bilan)
    const n28 = wb.getWorksheet('Note 28');
    const c28 = noteMap.get('Note 28');
    if (n28 && c28?.lignes) {
      const r28 = [13, 14, 15, 18, 21, 25];
      c28.lignes.forEach((l: any, idx: number) => {
        const r = r28[idx];
        if (!r) return;
        setNum(n28, `E${r}`, l.anneeN1 || 0);
        setNum(n28, `L${r}`, l.anneeN || 0);
      });
      const dotOuv = (c28.lignes.slice(0, 3) as any[]).reduce((s, l) => s + (l.anneeN1 || 0), 0);
      const dotClo = (c28.lignes.slice(0, 3) as any[]).reduce((s, l) => s + (l.anneeN || 0), 0);
      const ctOuv = (c28.lignes.slice(3) as any[]).reduce((s, l) => s + (l.anneeN1 || 0), 0);
      const ctClo = (c28.lignes.slice(3) as any[]).reduce((s, l) => s + (l.anneeN || 0), 0);
      setNum(n28, 'E16', dotOuv); setNum(n28, 'L16', dotClo);
      setNum(n28, 'E30', ctOuv); setNum(n28, 'L30', ctClo);
      setNum(n28, 'E33', dotOuv + ctOuv); setNum(n28, 'L33', dotClo + ctClo);
    }

    fillSimpleTable('Note 29', 'F', 'G', 'H', [
      ...fromLignes('Note 29', [11, 14], 'fraisFinanciers'),
      { row: 23, ...sumNoteRows('Note 29', 'fraisFinanciers') },
      ...fromLignes('Note 29', [25, 28], 'revenusFinanciers'),
      { row: 34, ...sumNoteRows('Note 29', 'revenusFinanciers') },
      {
        row: 36,
        valN: sumNoteRows('Note 29', 'revenusFinanciers').valN - sumNoteRows('Note 29', 'fraisFinanciers').valN,
        valN1: sumNoteRows('Note 29', 'revenusFinanciers').valN1 - sumNoteRows('Note 29', 'fraisFinanciers').valN1,
      },
    ]);
    fillSimpleTable('Note 30', 'E', 'F', 'G', [
      ...fromLignes('Note 30', [11, 18, 19], 'chargesHao'),
      { row: 21, ...sumNoteRows('Note 30', 'chargesHao') },
      ...fromLignes('Note 30', [23, 31], 'produitsHao'),
      { row: 32, ...sumNoteRows('Note 30', 'produitsHao') },
      {
        row: 34,
        valN: sumNoteRows('Note 30', 'produitsHao').valN - sumNoteRows('Note 30', 'chargesHao').valN,
        valN1: sumNoteRows('Note 30', 'produitsHao').valN1 - sumNoteRows('Note 30', 'chargesHao').valN1,
      },
    ]);

    // Note 32 (Production de l'exercice) & Note 33 (Achats destinés à la production)
    const n32 = wb.getWorksheet('Note 32');
    const c32 = noteMap.get('Note 32');
    if (n32 && c32?.lignes?.[0]) {
      setNum(n32, 'E28', c32.lignes[0].anneeN || 0);
      setNum(n32, 'E30', c32.lignes[0].anneeN || 0);
    }
    const n33 = wb.getWorksheet('Note 33');
    const c33 = noteMap.get('Note 33');
    if (n33 && c33?.lignes?.[0]) {
      setNum(n33, 'E33', c33.lignes[0].anneeN || 0);
      setNum(n33, 'E35', c33.lignes[0].anneeN || 0);
    }

    // Note 27B (Effectifs & masse salariale RH ventilés YA..YG)
    const n27b = wb.getWorksheet('Note 27B');
    const c27b = noteMap.get('Note 27B');
    if (n27b && c27b) {
      const writeCatRow = (row: number, b: any) => {
        if (!b) return;
        setNum(n27b, `F${row}`, b.natH || 0);
        setNum(n27b, `G${row}`, b.natF || 0);
        setNum(n27b, `H${row}`, b.ohH || 0);
        setNum(n27b, `I${row}`, b.ohF || 0);
        setNum(n27b, `J${row}`, b.horsH || 0);
        setNum(n27b, `K${row}`, b.horsF || 0);
        setNum(n27b, `L${row}`, b.totEff || 0);
        setNum(n27b, `N${row}`, b.msNatH || 0);
        setNum(n27b, `O${row}`, b.msNatF || 0);
        setNum(n27b, `P${row}`, b.msOhH || 0);
        setNum(n27b, `Q${row}`, b.msOhF || 0);
        setNum(n27b, `R${row}`, b.msHorsH || 0);
        setNum(n27b, `S${row}`, b.msHorsF || 0);
        setNum(n27b, `T${row}`, b.totMs || 0);
      };
      if (c27b.parCategorie) {
        writeCatRow(13, c27b.parCategorie.YA);
        writeCatRow(14, c27b.parCategorie.YB);
        writeCatRow(16, c27b.parCategorie.YC);
        writeCatRow(18, c27b.parCategorie.YD);
        writeCatRow(22, c27b.parCategorie.YF);
        writeCatRow(23, c27b.parCategorie.YG);
      }
      setNum(n27b, 'F20', c27b.nationauxH || 0);
      setNum(n27b, 'G20', c27b.nationauxF || 0);
      setNum(n27b, 'H20', c27b.ohadaH || 0);
      setNum(n27b, 'I20', c27b.ohadaF || 0);
      setNum(n27b, 'J20', c27b.horsOhadaH || 0);
      setNum(n27b, 'K20', c27b.horsOhadaF || 0);
      setNum(n27b, 'L20', c27b.effectifTotal || 0);
      setNum(n27b, 'T20', c27b.masseSalariale || 0);
      setNum(n27b, 'L39', c27b.effectifTotal || 0);
      setNum(n27b, 'T39', c27b.masseSalariale || 0);
    }

    // Note 31 (5 exercices N à N-4)
    const n31 = wb.getWorksheet('Note 31');
    const c31 = noteMap.get('Note 31');
    if (n31 && c31?.lignes) {
      const rIdx = [13, 20, 21, 23, 24, 25, 30, 32, 33];
      c31.lignes.forEach((l: any, i: number) => {
        const r = rIdx[i];
        if (!r) return;
        setNum(n31, `G${r}`, l.anneeN || 0);
        setNum(n31, `H${r}`, l.anneeN1 || 0);
        setNum(n31, `I${r}`, l.n2 || 0);
        setNum(n31, `J${r}`, l.n3 || 0);
        setNum(n31, `K${r}`, l.n4 || 0);
      });
    }

    // Note 34 (Synthèse des indicateurs financiers)
    const n34 = wb.getWorksheet('Note 34');
    const c34 = noteMap.get('Note 34');
    if (n34 && c34?.indicateurs) {
      const rows34 = [8, 9, 11, 16, 17, 25, 27, 37, 43, 45, 56];
      c34.indicateurs.forEach((ind: any, i: number) => {
        const r = rows34[i];
        if (!r) return;
        setNum(n34, `G${r}`, Math.round((ind.anneeN || 0) / 1000));
        setNum(n34, `H${r}`, Math.round((ind.anneeN1 || 0) / 1000));
        n34.getCell(`I${r}`).value = pctDecimal(ind.anneeN || 0, ind.anneeN1 || 0);
      });
    }

    // Note 36 (Marquer le régime fiscal actif du contribuable)
    const n36 = wb.getWorksheet('Note 36');
    const c36 = noteMap.get('Note 36');
    if (n36 && c36?.regimeFiscal) {
      const reg = String(c36.regimeFiscal).toUpperCase();
      if (reg.includes('SIMPLIF')) n36.getCell('G33').value = 'X (Retenu)';
      else if (reg.includes('SYNTH')) n36.getCell('G35').value = 'X (Retenu)';
      else if (reg.includes('FORFAIT')) n36.getCell('G37').value = 'X (Retenu)';
      else n36.getCell('G31').value = 'X (Retenu)';
    }

    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out);
  }

  static async buildSMTWorkbook(input: BuildExcelSmtInput): Promise<Buffer> {
    const tplPath = resolveTemplatePath('etats-financiers-smt.xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(tplPath);

    const { entite, smtData, listeNotes } = input;

    for (const ws of wb.worksheets) {
      fillCommonHeaders(ws, entite);
    }

    // 1. BILAN SMT
    const wsBilan = wb.getWorksheet('BILAN');
    if (wsBilan) {
      for (const a of smtData.bilan.actif) {
        setNum(wsBilan, `D${a.row}`, a.netN);
        setNum(wsBilan, `E${a.row}`, a.netN1);
      }
      for (const p of smtData.bilan.passif) {
        setNum(wsBilan, `H${p.row}`, p.netN);
        setNum(wsBilan, `I${p.row}`, p.netN1);
      }
    }

    // 2. RESULTAT SMT
    const wsResultat = wb.getWorksheet('RESULTAT');
    if (wsResultat) {
      for (const r of smtData.resultat.lignes) {
        setNum(wsResultat, `E${r.row}`, r.montantN);
        setNum(wsResultat, `F${r.row}`, r.montantN1);
      }
    }

    // 3. Liste notes SMT
    const wsListe = wb.getWorksheet('Liste notes');
    if (wsListe) {
      for (const n of listeNotes) {
        wsListe.getCell(`D${n.row}`).value = n.applicable ? 'X' : '';
        wsListe.getCell(`E${n.row}`).value = n.applicable ? '' : 'X';
      }
    }

    // 4. Note 1 SMT (Suivi matériel/mobilier/cautions)
    const wsN1 = wb.getWorksheet('Note 1');
    if (wsN1) {
      smtData.note1Materiel.slice(0, 14).forEach((m, idx) => {
        const r = 9 + idx;
        wsN1.getCell(`B${r}`).value = m.date;
        wsN1.getCell(`C${r}`).value = m.designation;
        setNum(wsN1, `D${r}`, m.montant);
        if (m.dateSortie) wsN1.getCell(`E${r}`).value = m.dateSortie;
        if (m.prixCession !== undefined) setNum(wsN1, `F${r}`, m.prixCession);
      });
    }

    // 5. Note 2 SMT (Etat des stocks)
    const wsN2 = wb.getWorksheet('Note 2');
    if (wsN2) {
      smtData.note2Stocks.lignes.slice(0, 12).forEach((s, idx) => {
        const r = 9 + idx;
        wsN2.getCell(`B${r}`).value = s.reference;
        wsN2.getCell(`C${r}`).value = s.designation;
        setNum(wsN2, `D${r}`, s.quantite);
        setNum(wsN2, `E${r}`, s.prixUnitaire);
        setNum(wsN2, `F${r}`, s.montant);
      });
      setNum(wsN2, 'F22', smtData.note2Stocks.stockFinal);
      setNum(wsN2, 'F23', smtData.note2Stocks.stockInitial);
    }

    // 6. Note 3 SMT (Créances et dettes non échues)
    const wsN3 = wb.getWorksheet('Note 3');
    if (wsN3) {
      smtData.note3CreancesDettes.creances.slice(0, 8).forEach((c, idx) => {
        const r = 9 + idx;
        wsN3.getCell(`B${r}`).value = c.date;
        wsN3.getCell(`C${r}`).value = c.nom;
        setNum(wsN3, `D${r}`, c.montantFin);
        setNum(wsN3, `E${r}`, c.montantDebut);
        wsN3.getCell(`F${r}`).value = pctDecimal(c.montantFin, c.montantDebut);
      });
      setNum(wsN3, 'D17', smtData.note3CreancesDettes.totalCreancesFin);
      setNum(wsN3, 'E17', smtData.note3CreancesDettes.totalCreancesDebut);

      smtData.note3CreancesDettes.dettes.slice(0, 7).forEach((d, idx) => {
        const r = 20 + idx;
        wsN3.getCell(`B${r}`).value = d.date;
        wsN3.getCell(`C${r}`).value = d.nom;
        setNum(wsN3, `D${r}`, d.montantFin);
        setNum(wsN3, `E${r}`, d.montantDebut);
        wsN3.getCell(`F${r}`).value = pctDecimal(d.montantFin, d.montantDebut);
      });
      setNum(wsN3, 'D27', smtData.note3CreancesDettes.totalDettesFin);
      setNum(wsN3, 'E27', smtData.note3CreancesDettes.totalDettesDebut);
    }

    // 7. Note 4 SMT (Journal de trésorerie)
    const wsN4 = wb.getWorksheet('Note 4');
    if (wsN4) {
      setNum(wsN4, 'G10', smtData.note4Tresorerie.reportANouveau);
      smtData.note4Tresorerie.lignes.slice(0, 11).forEach((l, idx) => {
        const r = 11 + idx;
        wsN4.getCell(`C${r}`).value = l.date;
        wsN4.getCell(`D${r}`).value = l.libelle;
        setNum(wsN4, `E${r}`, l.recette);
        setNum(wsN4, `F${r}`, l.depense);
        setNum(wsN4, `G${r}`, l.solde);
        if (l.ventilation === 'VENTES') setNum(wsN4, `H${r}`, l.recette);
        else if (l.recette > 0) setNum(wsN4, `I${r}`, l.recette);
        if (l.ventilation === 'ACHATS') setNum(wsN4, `K${r}`, l.depense);
        else if (l.ventilation === 'LOYERS') setNum(wsN4, `M${r}`, l.depense);
        else if (l.ventilation === 'SALAIRES') setNum(wsN4, `N${r}`, l.depense);
        else if (l.ventilation === 'IMPOTS') setNum(wsN4, `O${r}`, l.depense);
        else if (l.depense > 0) setNum(wsN4, `P${r}`, l.depense);
      });
      setNum(wsN4, 'G22', smtData.note4Tresorerie.soldeAReporter);
    }

    // 8. Créances SMT
    const wsCreances = wb.getWorksheet('Créances');
    if (wsCreances) {
      smtData.creancesImpayees.slice(0, 14).forEach((c, idx) => {
        const r = 9 + idx;
        wsCreances.getCell(`B${r}`).value = c.date;
        wsCreances.getCell(`C${r}`).value = c.numeroFacture;
        wsCreances.getCell(`D${r}`).value = c.client;
        setNum(wsCreances, `E${r}`, c.montant);
        if (c.datePaiement) wsCreances.getCell(`F${r}`).value = c.datePaiement;
      });
    }

    // 9. Dettes SMT
    const wsDettes = wb.getWorksheet('Dettes');
    if (wsDettes) {
      smtData.dettesAPayer.slice(0, 14).forEach((d, idx) => {
        const r = 9 + idx;
        wsDettes.getCell(`B${r}`).value = d.date;
        wsDettes.getCell(`C${r}`).value = d.numeroFacture;
        wsDettes.getCell(`D${r}`).value = d.fournisseur;
        setNum(wsDettes, `E${r}`, d.montant);
        if (d.datePaiement) wsDettes.getCell(`F${r}`).value = d.datePaiement;
      });
    }

    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out);
  }
}
