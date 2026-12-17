// 단위 시험은 한국어 화면으로 돈다(시험의 기대값이 한국어 문구). 영어 문구는 test/i18n.test.ts가 따로 본다
import { setLang } from '../src/shared/i18n'

setLang('ko')
