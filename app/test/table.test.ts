// 노트 편집기의 표: 원문을 줄과 칸으로 나누기, 칸의 글, 행·열 넣기와 지우기
import { describe, expect, it } from 'vitest'
import { cellText, editTable, parseTable } from '../src/renderer/src/preview'
import { t } from '../src/shared/i18n'

const TABLE = '| 이름 | 값 | 비고 |\n| --- | :---: | ---: |\n| 가 | 1 | **굵게** |\n| 나 | 2 | a \\| b |'

describe('노트의 표', () => {
  it('줄과 칸, 정렬을 읽는다. 칸 수가 모자라면 빈칸으로 채운다', () => {
    const p = parseTable(TABLE)!
    expect(p.align).toEqual([undefined, 'center', 'right'])
    expect(p.rows.map((r) => r.cells.map((c) => c.text))).toEqual([['이름', '값', '비고'], ['가', '1', '**굵게**'], ['나', '2', 'a \\| b']])
    expect(p.rows.map((r) => r.line)).toEqual([0, 2, 3])
    // 칸의 글이 그 줄에서 시작하는 자리
    expect(TABLE.split('\n')[2].slice(p.rows[1].cells[2].at, p.rows[1].cells[2].at + 6)).toBe('**굵게**')
    expect(parseTable('| a | b |\n|---|---|\n| 하나 |')!.rows[1].cells.map((c) => c.text)).toEqual(['하나', ''])
    expect(parseTable('a | b\n--- | ---\n1 | 2')!.rows[1].cells.map((c) => c.text)).toEqual(['1', '2'])
    expect(parseTable('| a |\n| 아님 |')).toBeUndefined()
  })

  it('앞에 공백으로 들여 쓴 표(붙여 넣은 글)도 읽고, 고쳐도 들여쓰기를 둔다. 칸 안의 코드는 글로', () => {
    const md = "  | 속성 | 기본값 | 값 |\n  |---|---|---|\n  | `ParameterNameCase` | `None` | `None` 이름 그대로 / `Lower` 소문자 |\n  | `Mode` | `Y` | 함수 호출 `SELECT * FROM 함수(...)` |"
    const p = parseTable(md)!
    expect(p.rows.map((r) => r.cells.map((c) => cellText(c.text)))).toEqual([['속성', '기본값', '값'], ['ParameterNameCase', 'None', 'None 이름 그대로 / Lower 소문자'], ['Mode', 'Y', '함수 호출 SELECT * FROM 함수(...)']])
    expect(editTable(md, { kind: 'addRow', at: 2 })!.split('\n').every((l) => l.startsWith('  | '))).toBe(true)
  })

  it('칸의 글은 마크다운 기호를 뺀 글자다', () => {
    expect(cellText('**굵게** _기울임_ `코드` ~~취소~~')).toBe('굵게 기울임 코드 취소')
    expect(cellText('[링크](https://example.com) a \\| b')).toBe('링크 a | b')
    expect(cellText('<b>태그</b>')).toBe('<b>태그</b>') // HTML로 해석하지 않는다(화면은 textContent로 그림)
  })

  it('행·열을 넣고 지우고, 정렬을 바꾼다. 칸의 원문은 그대로 둔다', () => {
    expect(editTable(TABLE, { kind: 'addRow', at: 2 })).toBe('| 이름 | 값 | 비고 |\n| --- | :---: | ---: |\n| 가 | 1 | **굵게** |\n| 나 | 2 | a \\| b |\n|  |  |  |')
    expect(editTable(TABLE, { kind: 'addRow', at: 0 })!.split('\n')[2]).toBe('|  |  |  |')
    expect(editTable(TABLE, { kind: 'addCol', at: 3 })).toBe(`| 이름 | 값 | 비고 | ${t('Column {n}', { n: 4 })} |\n| --- | :---: | ---: | --- |\n| 가 | 1 | **굵게** |  |\n| 나 | 2 | a \\| b |  |`)
    expect(editTable(TABLE, { kind: 'addCol', at: 0 })!.split('\n')[1]).toBe('| --- | --- | :---: | ---: |')
    expect(editTable(TABLE, { kind: 'delRow', row: 0 })).toBe('| 이름 | 값 | 비고 |\n| --- | :---: | ---: |\n| 나 | 2 | a \\| b |')
    expect(editTable(TABLE, { kind: 'delCol', col: 1 })).toBe('| 이름 | 비고 |\n| --- | ---: |\n| 가 | **굵게** |\n| 나 | a \\| b |')
    expect(editTable(TABLE, { kind: 'align', col: 0, align: 'center' })!.split('\n')[1]).toBe('| :---: | :---: | ---: |')
    // 할 수 없는 것: 머리 줄 지우기, 하나 남은 열 지우기, 범위 밖
    expect(editTable(TABLE, { kind: 'delRow', row: -1 })).toBeUndefined()
    expect(editTable('| a |\n| --- |\n| 1 |', { kind: 'delCol', col: 0 })).toBeUndefined()
    expect(editTable(TABLE, { kind: 'addRow', at: 9 })).toBeUndefined()
    expect(editTable('표 아님', { kind: 'addRow', at: 0 })).toBeUndefined()
  })
})
