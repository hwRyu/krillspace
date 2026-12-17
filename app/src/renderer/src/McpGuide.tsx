// MCP 서버가 처음인 사람에게: 무엇이고, 어디서 찾고, 어떻게 더하는지를 펼쳐 보는 안내.
// 업무 칸 ✏️의 "연결할 MCP 서버"와 설정 > MCP 서버에 같이 쓴다. 바깥 링크는 기본 브라우저로 열린다(메인의 setWindowOpenHandler).

import { t } from '../../shared/i18n'
import { Icon } from './Icon'

/** 사람이 브라우저에서 찾아볼 수 있는 MCP 서버 목록 */
export const MCP_REGISTRY = 'https://registry.modelcontextprotocol.io/'
export const MCP_REGISTRY_GITHUB = 'https://github.com/mcp'

/** where: 어느 화면에 놓였나(더하는 방법의 글이 다르다) */
export function McpGuide({ where }: { where: 'project' | 'settings' }) {
  return (
    <details className="mcp-guide" data-testid="mcp-guide">
      <summary>{t('New to MCP servers? How to find and add one')}</summary>
      <p>{t('An MCP server gives the AI more tools, such as a design tool, an issue tracker or a database. You rarely make one yourself: a service publishes its own, and you only write down how to reach it.')}</p>
      <h6>{t('Two kinds')}</h6>
      <ul>
        <li>
          <b>{t('Address (https://…)')}</b>: {t('The server already runs at the service. Nothing runs on this computer. It often asks you to sign in.')}
        </li>
        <li>
          <b>{t('Command (for example npx -y package-name)')}</b>:{' '}
          {t('You do not start it yourself. The program is downloaded and started on this computer each time it is needed, and stops afterwards. npx needs Node.js and uvx needs uv: type node --version in the terminal to see if Node.js is there.')}
        </li>
      </ul>
      <h6>{t('Where to find one')}</h6>
      <ul>
        <li>{t('The help pages of the service you want: search the web for "(service name) MCP". They show the address or the command to copy.')}</li>
        <li>
          {t('Lists you can search:')}{' '}
          <button type="button" className="mcp-guide-link" data-testid="mcp-guide-registry" onClick={() => window.open(MCP_REGISTRY)}>
            {t('Official MCP Registry')} <Icon name="external" />
          </button>{' '}
          <button type="button" className="mcp-guide-link" data-testid="mcp-guide-github" onClick={() => window.open(MCP_REGISTRY_GITHUB)}>
            {t('GitHub MCP Registry')} <Icon name="external" />
          </button>
        </li>
      </ul>
      <h6>{t('How to add it')}</h6>
      <ul>
        {where === 'project' ? (
          <>
            <li>{t('Press + under "This project\'s servers", give it a short name, and paste the address or the whole command into "Command or address".')}</li>
            <li>{t('If the service gave you a key (API key, token), write it in "Key (if needed)": the name the help pages show on the left, the key on the right. It is stored as plain text in the notes folder; to keep it locked on this device, add the server in Settings > MCP servers instead.')}</li>
            <li>{t('If the help pages show JSON (mcpServers …), add the server first and then press the pencil button to edit the list as text.')}</li>
          </>
        ) : (
          <>
            <li>{t('Press "Add an MCP server". For an address, choose "Address (HTTP)" and paste it. For a command, choose "Run a command", put the first word (for example npx) in Command and the rest in Arguments, one per line.')}</li>
            <li>{t('If the service gave you a key (API key, token), add it under Headers for an address (most services want the name Authorization and the value "Bearer " followed by the key) or under Environment variables for a command. It is kept locked on this device.')}</li>
            <li>{t('If the server asks you to sign in instead, press Sign in after adding it.')}</li>
          </>
        )}
        <li>{t('Easiest: ask the AI in a chat or the terminal, "Find the ○○ MCP server and add it to the app". It fills in the form in Settings > MCP servers; you check it and save.')}</li>
      </ul>
      <p className="mcp-guide-warn">{t('A command-type server is a program that runs on this computer as you. Add only ones from a source you trust.')}</p>
    </details>
  )
}
