import { expect, test } from '@playwright/test'
import { turn, workReader } from './fixtures/work-snapshot'

const prompt = turn('user', 'Ready?', { via: { kind: 'api' } })

test('T1914 a question in any sentence of the last answer counts in either script', async () => {
    for (const text of ['Which one? We can wait.', '진행할까요？', "Can't start? I won't wait.", '**계속할까요?**', '> quoted\n\nChoose one?', 'See [details](https://x.test). OK?']) {
        const result = await workReader([prompt, turn('assistant', text)]).work()
        expect(result.work?.asks, text).toBe(true)
    }
})

test('T1914 questions in code, quotations and links are not requests', async () => {
    for (const text of [
        'Done.', '선택해 주세요.', 'a?b', 'Run `ask?`', '```sh\nContinue?\n```', '~~~\nContinue?\n~~~',
        '> Choose one?\n\nDone.', '「진행할까요?」라고 물었다.', 'They said “Continue?”',
        'https://example.test/help?', '[Continue?](https://example.test)', '[a](https://example.test/q?)'
    ]) {
        const result = await workReader([prompt, turn('assistant', text)]).work()
        expect(result.work?.asks, text).toBe(false)
    }
})

test('T1914 prompts, previous answers, internal reasoning, interim messages and errors cannot ask on behalf of the final reply', async () => {
    const result = await workReader([prompt, turn('assistant', 'Approve?'), prompt, turn('assistant', '', { parts: [
        { kind: 'thinking', text: 'Why?' },
        { kind: 'text', phase: 'commentary', text: 'Proceed?' },
        { kind: 'text', error: true, text: 'Retry?' },
        { kind: 'text', phase: 'final_answer', text: 'Done.' }
    ] })]).work()
    expect(result.work?.asks).toBe(false)
})

test('T1914 the specified Korean requests count only in the answer’s prose', async () => {
    for (const text of ['시간을 정해 주세요.', '색을 골라 주세요.', '알려 주세요.', '말씀해 주세요.', '답을 주세요.', '확인 부탁드립니다.', '승인 대기 중입니다.']) {
        const result = await workReader([prompt, turn('assistant', text)]).work()
        expect(result.work?.asks, text).toBe(true)
    }
    for (const text of ['> 승인', '“알려 주세요.”', '「답을 주세요.」', '`확인 부탁`', '[말씀해 주세요](https://example.test)', 'https://example.test/승인']) {
        const result = await workReader([prompt, turn('assistant', text)]).work()
        expect(result.work?.asks, text).toBe(false)
    }
})
