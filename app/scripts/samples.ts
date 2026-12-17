// 시험용 문서 파일을 만든다(e2e와 단위 테스트가 함께 쓴다). 실제 Word, PowerPoint, 한글이 만든 파일이 아니라
// 형식의 최소 구성으로 직접 만든 것이다.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import initRhwp, { HwpDocument } from '@rhwp/core'
import { strToU8, zipSync } from 'fflate'
import * as XLSX from 'xlsx'

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`
const zip = (files: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))))
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = (items: [id: string, type: string, target: string][]) =>
  xml(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items
      .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
      .join('')}</Relationships>`,
  )

/** 문단 둘과 표 하나가 든 Word 문서 */
export function sampleDocx(title: string, body: string): Buffer {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const p = (text: string, bold = false) => `<w:p><w:r>${bold ? '<w:rPr><w:b/><w:sz w:val="36"/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
  const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`
  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="000000"/>`).join('')
  return zip({
    '[Content_Types].xml': xml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    '_rels/.rels': rels([['rId1', 'officeDocument', 'word/document.xml']]),
    'word/document.xml': xml(
      `<w:document xmlns:w="${W}"><w:body>${p(title, true)}${p(body)}<w:tbl><w:tblPr><w:tblBorders>${border}</w:tblBorders></w:tblPr><w:tr>${cell('품목')}${cell('금액')}</w:tr><w:tr>${cell('설치비')}${cell('1,200,000')}</w:tr></w:tbl><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    ),
  })
}

/** 시트 둘이 든 Excel 문서. 첫 시트에는 합친 셀과 숫자 형식이 있다 */
export function sampleXlsx(): Buffer {
  const wb = XLSX.utils.book_new()
  const first = XLSX.utils.aoa_to_sheet([
    ['견적 내역', null, null],
    ['품목', '수량', '금액'],
    ['설치비', 2, 1200000],
    ['유지보수', 12, 350000.5],
  ])
  first['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }]
  first['C3'].z = '#,##0'
  XLSX.utils.book_append_sheet(wb, first, '견적')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['둘째 시트의 내용']]), '비고')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

/** 행이 많은 Excel 문서(잘라서 보여 주는지 확인용) */
export function sampleBigXlsx(rows: number): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: rows }, (_, i) => [i + 1, `행 ${i + 1}`])), '많은 행')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

/** 슬라이드 둘이 든 PowerPoint 문서 */
export function samplePptx(titles: [string, string]): Buffer {
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
  const R = REL
  const ns = `xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"`
  const tree = (shapes: string) =>
    `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld>`
  const box = (id: number, text: string, y: number, size: number, fill?: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="box${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="${y}"/><a:ext cx="7315200" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : ''}</p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" sz="${size}"><a:solidFill><a:srgbClr val="1F1F1F"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
  const slide = (title: string, sub: string) => xml(`<p:sld ${ns}>${tree(box(2, title, 914400, 4000, 'DBEAFE') + box(3, sub, 2743200, 2000))}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`)
  const clrMap = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
  const color = (name: string, val: string) => `<a:${name}><a:srgbClr val="${val}"/></a:${name}>`
  const fonts = (n: string) => `<a:${n}><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:${n}>`
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
  const line = `<a:ln w="9525">${fill}</a:ln>`
  const fx = '<a:effectStyle><a:effectLst/></a:effectStyle>'
  return zip({
    '[Content_Types].xml': xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`,
    ),
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': xml(
      `<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    ),
    'ppt/_rels/presentation.xml.rels': rels([
      ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rId2', 'slide', 'slides/slide1.xml'],
      ['rId3', 'slide', 'slides/slide2.xml'],
      ['rId4', 'theme', 'theme/theme1.xml'],
    ]),
    'ppt/slides/slide1.xml': slide(titles[0], '첫 슬라이드의 설명'),
    'ppt/slides/_rels/slide1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
    'ppt/slides/slide2.xml': slide(titles[1], '둘째 슬라이드의 설명'),
    'ppt/slides/_rels/slide2.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml': xml(`<p:sldLayout ${ns} type="blank">${tree('')}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slideMasters/slideMaster1.xml': xml(
      `<p:sldMaster ${ns}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${tree('').replace('<p:cSld>', '').replace('</p:cSld>', '')}</p:cSld>${clrMap}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    ),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([
      ['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rId2', 'theme', '../theme/theme1.xml'],
    ]),
    'ppt/theme/theme1.xml': xml(
      `<a:theme xmlns:a="${A}" name="t"><a:themeElements><a:clrScheme name="c"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>${color('dk2', '1F497D')}${color('lt2', 'EEECE1')}${color('accent1', '4F81BD')}${color('accent2', 'C0504D')}${color('accent3', '9BBB59')}${color('accent4', '8064A2')}${color('accent5', '4BACC6')}${color('accent6', 'F79646')}${color('hlink', '0000FF')}${color('folHlink', '800080')}</a:clrScheme><a:fontScheme name="f">${fonts('majorFont')}${fonts('minorFont')}</a:fontScheme><a:fmtScheme name="m"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${line}${line}${line}</a:lnStyleLst><a:effectStyleLst>${fx}${fx}${fx}</a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
    ),
  })
}

/** 글자 한 줄이 든 한글 문서(HWP 5.0과 HWPX). rhwp로 빈 문서를 만들어 글자를 넣고 내보낸다 */
export async function sampleHwp(text: string): Promise<{ hwp: Buffer; hwpx: Buffer }> {
  // rhwp는 글자 폭을 이 함수로 묻는다. Node에는 캔버스가 없어 어림값을 준다
  ;(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, t) => t.length * 10
  // 프로젝트 폴더에서 실행한다고 본다(npm run e2e, npm test)
  await initRhwp({ module_or_path: readFileSync(join(process.cwd(), 'node_modules/@rhwp/core/rhwp_bg.wasm')) })
  const doc = HwpDocument.createEmpty()
  try {
    doc.insertText(0, 0, 0, text)
    return { hwp: Buffer.from(doc.exportHwp()), hwpx: Buffer.from(doc.exportHwpx()) }
  } finally {
    doc.free()
  }
}
