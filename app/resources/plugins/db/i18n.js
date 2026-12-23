// DB 플러그인의 작은 사전. 플러그인은 앱의 t()를 쓸 수 없으므로(격리된 창) 따로 둔다.
// 소스의 글은 영어, 한국어는 이 사전에서 찾는다. 언어는 앱이 krillspace.locale로 알려 준다(못 받으면 영어).
// 이 파일의 한국어 줄은 사전 값이라 줄 끝에 i18n-ok를 붙여 scripts/check-i18n.ts가 건너뛰게 한다.
/* exported I18N, tr */
'use strict'

const I18N = (() => {
  const KO = {
    Databases: '데이터베이스', // i18n-ok
    'Saved queries': '저장한 쿼리', // i18n-ok
    'Press Cmd/Ctrl+S in a query tab to save it here.': '쿼리 탭에서 Cmd/Ctrl+S를 누르면 여기에 저장됩니다.', // i18n-ok
    'Open and run': '열고 실행', // i18n-ok
    'Name and description': '이름과 설명', // i18n-ok
    'Name and description…': '이름과 설명…', // i18n-ok
    'Open': '열기', // i18n-ok
    'Copy the SQL': 'SQL 복사', // i18n-ok
    'Write a query first.': '먼저 쿼리를 쓰세요.', // i18n-ok
    'Save query': '쿼리 저장', // i18n-ok
    'Save query (Cmd/Ctrl+S)': '쿼리 저장 (Cmd/Ctrl+S)', // i18n-ok
    'Saves to {name}. The AI and your phone can use it too.': '{name}에 저장합니다. AI와 폰에서도 쓸 수 있습니다.', // i18n-ok
    'Saved “{name}”.': '“{name}”을(를) 저장했습니다.', // i18n-ok
    'Delete “{name}”?': '“{name}”을(를) 지울까요?', // i18n-ok
    'The saved query is removed. Open query tabs stay as they are.': '저장한 쿼리를 지웁니다. 열어 둔 쿼리 탭은 그대로 남습니다.', // i18n-ok
    'Description': '설명', // i18n-ok
    'What it shows and when to use it. The AI reads this too.': '무엇을 보여 주는지, 언제 쓰는지 적어 두세요. AI도 이 글을 읽습니다.', // i18n-ok
    'Save as new': '새로 저장', // i18n-ok
    'Blocked: this function isn’t checked for the AI on this data source.': '막음: 이 데이터 소스에서 AI가 쓸 수 있게 체크한 함수가 아닙니다.', // i18n-ok
    'Blocked: this names another database on the server. The AI reads only this data source’s database.': '막음: 서버의 다른 데이터베이스를 가리킵니다. AI는 이 데이터 소스의 데이터베이스만 읽습니다.', // i18n-ok
    'Procedures and functions the AI may run': 'AI가 실행할 수 있는 프로시저·함수', // i18n-ok
    'Procedures and functions the AI may run…': 'AI가 실행할 수 있는 프로시저·함수…', // i18n-ok
    'New query tab': '새 쿼리 탭', // i18n-ok
    'New table…': '새 테이블…', // i18n-ok
    'New view…': '새 뷰…', // i18n-ok
    'New procedure…': '새 프로시저…', // i18n-ok
    'New function…': '새 함수…', // i18n-ok
    'New table': '새 테이블', // i18n-ok
    'New view': '새 뷰', // i18n-ok
    'New procedure': '새 프로시저', // i18n-ok
    'New function': '새 함수', // i18n-ok
    'Add column': '열 추가', // i18n-ok
    Run: '실행', // i18n-ok
    Count: '행 수', // i18n-ok
    Query: '쿼리', // i18n-ok
    'Deleted {name}.': '{name}을(를) 지웠습니다.', // i18n-ok
    'Emptied {name}.': '{name}의 행을 모두 지웠습니다.', // i18n-ok
    'Count the rows': '행 수 세기', // i18n-ok
    'Add a column…': '열 추가…', // i18n-ok
    'Add a column': '열 추가', // i18n-ok
    'Write an INSERT statement': 'INSERT 문 쓰기', // i18n-ok
    'Rename…': '이름 바꾸기…', // i18n-ok
    'Copy the name': '이름 복사', // i18n-ok
    'Empty the table…': '테이블 비우기…', // i18n-ok
    'Delete…': '삭제…', // i18n-ok
    'AI may run': 'AI 실행 허용', // i18n-ok
    'Let the AI run it': 'AI 실행 허용', // i18n-ok
    'Stop letting the AI run it': 'AI 실행 허용 풀기', // i18n-ok
    'Write a query that uses it': '이 함수를 쓰는 쿼리 쓰기', // i18n-ok
    'Write a statement that runs it': '실행 문 쓰기', // i18n-ok
    'Edit the definition': '정의 고치기', // i18n-ok
    Duplicate: '복제', // i18n-ok
    Pin: '고정', // i18n-ok
    Unpin: '고정 풀기', // i18n-ok
    'Close other tabs': '다른 탭 닫기', // i18n-ok
    'Split right': '오른쪽으로 나누기', // i18n-ok
    'All tabs': '모든 탭', // i18n-ok
    'Split down': '아래로 나누기', // i18n-ok
    'Put all tabs in one group': '탭을 한 묶음으로 모으기', // i18n-ok
    'Close tabs to the right': '오른쪽 탭 닫기', // i18n-ok
    'Close all tabs': '모든 탭 닫기', // i18n-ok
    'Run the statement at the cursor (Cmd/Ctrl+Enter). With a selection, runs the selection': '커서가 있는 문장 실행(Cmd/Ctrl+Enter). 고른 글이 있으면 그것만', // i18n-ok
    'Run everything in this tab (Cmd/Ctrl+Shift+Enter)': '이 탭의 글 모두 실행(Cmd/Ctrl+Shift+Enter)', // i18n-ok
    'Write SQL. Cmd/Ctrl+Enter runs the statement at the cursor (statements are separated by blank lines), Cmd/Ctrl+Shift+Enter runs everything.': 'SQL을 쓰세요. Cmd/Ctrl+Enter는 커서가 있는 문장(빈 줄로 나뉜 덩어리), Cmd/Ctrl+Shift+Enter는 전체를 실행합니다.', // i18n-ok
    'Lets the AI run it (procedures ask you each time) or use it in queries': 'AI가 실행하거나(프로시저는 매번 묻습니다) 쿼리에서 쓸 수 있게 합니다', // i18n-ok
    'Apply the change (Cmd/Ctrl+Enter)': '고친 것 적용(Cmd/Ctrl+Enter)', // i18n-ok
    'Applying…': '적용하는 중…', // i18n-ok
    'Applied. ({ms} ms)': '적용했습니다. ({ms} ms)', // i18n-ok
    'This can’t be undone. Run it?': '되돌릴 수 없습니다. 실행할까요?', // i18n-ok
    'Run this?': '실행할까요?', // i18n-ok
    'Not run.': '실행하지 않았습니다.', // i18n-ok
    'Done. {n} rows affected.': '완료. {n}개 행이 바뀌었습니다.', // i18n-ok
    'DROP deletes the object for good.': 'DROP은 객체를 영구히 지웁니다.', // i18n-ok
    'TRUNCATE deletes every row of the table.': 'TRUNCATE는 테이블의 모든 행을 지웁니다.', // i18n-ok
    'DELETE without WHERE deletes every row.': 'WHERE 없는 DELETE는 모든 행을 지웁니다.', // i18n-ok
    'UPDATE without WHERE changes every row.': 'WHERE 없는 UPDATE는 모든 행을 바꿉니다.', // i18n-ok
    'This database has no procedures or functions.': '이 데이터베이스에는 프로시저나 함수가 없습니다.', // i18n-ok
    'Nothing matches.': '맞는 것이 없습니다.', // i18n-ok
    '{n} of {total} checked': '{total}개 중 {n}개 체크', // i18n-ok
    'The AI may run {n} procedures and functions.': 'AI가 프로시저·함수 {n}개를 실행할 수 있습니다.', // i18n-ok
    'The AI can run only the checked ones (it asks you each time it runs a procedure) and use only the checked functions in its queries. Your own queries in the editor are not limited by this list.': 'AI는 체크한 것만 실행하고(프로시저는 실행할 때마다 묻습니다), 쿼리에서도 체크한 함수만 씁니다. 직접 쓰는 쿼리는 이 목록과 상관없이 실행됩니다.', // i18n-ok
    'Select all shown': '보이는 것 모두 선택', // i18n-ok
    'Filter by name': '이름으로 거르기', // i18n-ok
    'Data source': '데이터 소스', // i18n-ok
    'Add a data source': '데이터 소스 추가', // i18n-ok
    'Data source settings': '데이터 소스 설정', // i18n-ok
    'Procedures that may run': '실행해도 되는 프로시저', // i18n-ok
    'Refresh the object list': '객체 목록 새로 고침', // i18n-ok
    'Find text in names, bodies and column names (Cmd/Ctrl+Shift+F)': '이름·본문·열 이름에서 글자 찾기(Cmd/Ctrl+Shift+F)', // i18n-ok
    'Shows only data sources, folders and objects whose name has this text. To find text in bodies and columns, use Find (Cmd/Ctrl+Shift+F).': '이름에 이 글자가 든 데이터 소스·폴더·객체만 보입니다. 본문과 열에서 글자를 찾으려면 찾기(Cmd/Ctrl+Shift+F)를 쓰세요.', // i18n-ok
    'No names match.': '이름이 맞는 것이 없습니다.', // i18n-ok
    'Find text in this data source…': '이 데이터 소스에서 글자 찾기…', // i18n-ok
    'Find': '찾기', // i18n-ok
    'Text to find in names, bodies (definitions) and column names': '이름·본문(정의)·열 이름에서 찾을 글자', // i18n-ok
    Schemas: '스키마', // i18n-ok
    '(Removed data source)': '(지운 데이터 소스)', // i18n-ok
    'Close tabs of this data source': '이 데이터 소스의 탭 닫기', // i18n-ok
    'Kind': '종류', // i18n-ok
    'All': '전체', // i18n-ok
    'Found in': '맞은 곳', // i18n-ok
    'Names': '이름', // i18n-ok
    'Bodies': '본문', // i18n-ok
    'Column names': '열 이름', // i18n-ok
    'Type at least 2 characters. Finds the text in object names, in the bodies of views, procedures, functions and triggers, and in column names.': '두 글자 이상 넣으세요. 객체 이름, 뷰·프로시저·함수·트리거의 본문, 열 이름에서 그 글자를 찾습니다.', // i18n-ok
    'Nothing found in the places you picked.': '고른 곳에서는 찾은 것이 없습니다.', // i18n-ok
    '{n} places in {m} objects': '객체 {m}개에서 {n}곳', // i18n-ok
    'Column': '열', // i18n-ok
    'Body': '본문', // i18n-ok
    'Name': '이름', // i18n-ok
    'Paste the column name into the query window': '열 이름을 쿼리 창에 넣기', // i18n-ok
    'Drag to resize': '끌어서 크기 바꾸기', // i18n-ok
    'New query': '새 쿼리', // i18n-ok
    'Add a database to browse its tables, procedures and functions and to run queries. Only queries run: statements that change data are blocked, except on temporary tables and for procedures you check.':
      '데이터베이스를 추가하면 테이블·프로시저·함수를 둘러보고 쿼리를 실행할 수 있습니다. 조회만 실행됩니다: 데이터를 바꾸는 문장은 막히고, 임시 테이블과 체크한 프로시저만 예외입니다.', // i18n-ok
    'MSSQL, MySQL/MariaDB and PostgreSQL. Connect directly (SSL) or through an SSH tunnel.': 'MSSQL, MySQL/MariaDB, PostgreSQL. 직접(SSL) 또는 SSH 터널로 연결합니다.', // i18n-ok
    Name: '이름', // i18n-ok
    Type: '종류', // i18n-ok
    Database: '데이터베이스', // i18n-ok
    Host: '호스트', // i18n-ok
    Port: '포트', // i18n-ok
    'Instance name': '인스턴스 이름', // i18n-ok
    'Optional, e.g. SQLEXPRESS': '없어도 됨. 예: SQLEXPRESS', // i18n-ok
    User: '사용자', // i18n-ok
    Password: '비밀번호', // i18n-ok
    Encryption: '암호화', // i18n-ok
    "Encrypt (don't verify the certificate)": '암호화(인증서는 확인 안 함)', // i18n-ok
    'Encrypt and verify the certificate': '암호화하고 인증서 확인', // i18n-ok
    "Don't encrypt": '암호화 안 함', // i18n-ok
    'Trusted CA certificate (PEM, optional)': '믿을 CA 인증서(PEM, 없어도 됨)', // i18n-ok
    'Connect through an SSH tunnel': 'SSH 터널로 연결', // i18n-ok
    'SSH host': 'SSH 호스트', // i18n-ok
    'SSH port': 'SSH 포트', // i18n-ok
    'SSH user': 'SSH 사용자', // i18n-ok
    'Sign in with': '로그인 방법', // i18n-ok
    'Private key': '개인 키', // i18n-ok
    'Private key file': '개인 키 파일', // i18n-ok
    'SSH password': 'SSH 비밀번호', // i18n-ok
    'Key passphrase': '키 암호', // i18n-ok
    'If the key has one': '키에 암호가 있으면', // i18n-ok
    'Rows sent to the AI': 'AI에 보내는 행 수', // i18n-ok
    'Query time limit (seconds)': '쿼리 시간 제한(초)', // i18n-ok
    "Passwords are locked in this computer's keychain. Use an account that can only read: Krillspace blocks statements that change data, and with a read-only account the database blocks them too.":
      '비밀번호는 이 컴퓨터의 키 저장소에 잠가 둡니다. 읽기만 되는 계정을 쓰세요: Krillspace가 데이터를 바꾸는 문장을 막고, 읽기 전용 계정이면 데이터베이스도 한 번 더 막습니다.', // i18n-ok
    Delete: '삭제', // i18n-ok
    'Delete for real?': '정말 삭제할까요?', // i18n-ok
    'Test connection': '연결 시험', // i18n-ok
    Cancel: '취소', // i18n-ok
    Save: '저장', // i18n-ok
    'Only checked procedures can run, from the query editor or by the AI (the AI asks you each time). Their bodies can always be read.':
      '체크한 프로시저만 쿼리 편집기나 AI가 실행할 수 있습니다(AI는 매번 묻습니다). 본문은 언제든 볼 수 있습니다.', // i18n-ok
    Filter: '거르기', // i18n-ok
    'Check shown': '보이는 것 체크', // i18n-ok
    'Uncheck shown': '보이는 것 체크 해제', // i18n-ok
    'Something went wrong.': '문제가 생겼습니다.', // i18n-ok
    'Copied.': '복사했습니다.', // i18n-ok
    "Couldn't copy.": '복사하지 못했습니다.', // i18n-ok
    Tables: '테이블', // i18n-ok
    Views: '뷰', // i18n-ok
    Procedures: '프로시저', // i18n-ok
    Functions: '함수', // i18n-ok
    Triggers: '트리거', // i18n-ok
    Schema: '스키마', // i18n-ok
    'Loading…': '불러오는 중…', // i18n-ok
    '{n} objects': '객체 {n}개', // i18n-ok
    'No objects.': '객체가 없습니다.', // i18n-ok
    'Checked: may run': '체크됨: 실행 가능', // i18n-ok
    'Not checked: can’t run': '체크 안 됨: 실행 불가', // i18n-ok
    'Check to allow running': '체크해서 실행 허용', // i18n-ok
    Uncheck: '체크 해제', // i18n-ok
    'Show the first 100 rows': '처음 100행 보기', // i18n-ok
    'Paste the name into the query window': '쿼리 창에 이름 넣기', // i18n-ok
    'Show the definition': '정의 보기', // i18n-ok
    'Searching…': '찾는 중…', // i18n-ok
    'Nothing found.': '찾은 것이 없습니다.', // i18n-ok
    'Showing the first {n}. Search for something more specific.': '처음 {n}개만 보입니다. 더 구체적으로 찾아 보세요.', // i18n-ok
    Close: '닫기', // i18n-ok
    'Query {n}': '쿼리 {n}', // i18n-ok
    'Run (Cmd/Ctrl+Enter, the selection only if any)': '실행(Cmd/Ctrl+Enter, 고른 부분이 있으면 그것만)', // i18n-ok
    Stop: '멈추기', // i18n-ok
    'New session (drops this tab’s temporary tables)': '새 세션(이 탭의 임시 테이블을 지웁니다)', // i18n-ok
    'Write a query. Cmd/Ctrl+Enter runs it (or just the selection).': '쿼리를 쓰세요. Cmd/Ctrl+Enter로 실행합니다(고른 부분만도 됩니다).', // i18n-ok
    Copy: '복사', // i18n-ok
    'Open in a new query': '새 쿼리로 열기', // i18n-ok
    'Line {n}': '{n}번째 줄', // i18n-ok
    'Running…': '실행 중…', // i18n-ok
    'Run a statement and its results show here.': '문장을 실행하면 결과가 여기에 나옵니다.', // i18n-ok
    '{ms} ms': '{ms}ms', // i18n-ok
    'Started a new session. Temporary tables were dropped.': '새 세션을 시작했습니다. 임시 테이블은 지워졌습니다.', // i18n-ok
    'Blocked: only queries run on this data source. INSERT, UPDATE, DELETE, CREATE, DROP and the like work only on temporary tables.':
      '막힘: 이 데이터 소스에서는 조회만 실행됩니다. INSERT, UPDATE, DELETE, CREATE, DROP 같은 문장은 임시 테이블에만 됩니다.', // i18n-ok
    'Blocked: data can go only into a temporary table. In PostgreSQL and MySQL, create the temporary table with its columns first, then fill it with INSERT … SELECT.':
      '막힘: 데이터는 임시 테이블에만 넣을 수 있습니다. PostgreSQL·MySQL에서는 임시 테이블을 열을 적어 먼저 만든 뒤 INSERT … SELECT로 채우세요.', // i18n-ok
    'Blocked: this statement isn’t a query.': '막힘: 조회 문장이 아닙니다.', // i18n-ok
    'Blocked: this procedure isn’t checked for this data source. Check it in the procedure list first (PostgreSQL needs schema.name).':
      '막힘: 이 데이터 소스에서 체크하지 않은 프로시저입니다. 먼저 프로시저 목록에서 체크하세요(PostgreSQL은 스키마.이름으로).', // i18n-ok
    'Blocked: procedures are run with the run-procedure tool.': '막힘: 프로시저는 프로시저 실행 도구로 실행합니다.', // i18n-ok
    'Blocked: this setting can’t be changed here.': '막힘: 이 설정은 여기서 바꿀 수 없습니다.', // i18n-ok
    'Blocked: this function reaches outside the query (files, other connections or server settings).': '막힘: 이 함수는 쿼리 밖(파일, 다른 연결, 서버 설정)에 닿습니다.', // i18n-ok
    'Blocked: MySQL executable comments (/*! … */) aren’t allowed.': '막힘: MySQL의 실행되는 주석(/*! … */)은 쓸 수 없습니다.', // i18n-ok
    'There is nothing to run.': '실행할 것이 없습니다.', // i18n-ok
    'Blocked: the SQL couldn’t be read. Check for an unclosed quote or comment.': '막힘: SQL을 읽지 못했습니다. 닫히지 않은 따옴표나 주석이 있는지 보세요.', // i18n-ok
    'Statement {n}: ': '{n}번째 문장: ', // i18n-ok
    'Stopped: the time limit passed.': '멈춤: 시간 제한을 넘었습니다.', // i18n-ok
    'Stopped.': '멈췄습니다.', // i18n-ok
    'Result {n} ({rows})': '결과 {n} ({rows})', // i18n-ok
    'Done. {n} rows affected (temporary tables).': '끝났습니다. {n}행이 바뀌었습니다(임시 테이블).', // i18n-ok
    'Done. No rows returned.': '끝났습니다. 돌려받은 행이 없습니다.', // i18n-ok
    'Showing {shown} of {total} rows': '{total}행 중 {shown}행 보임', // i18n-ok
    '{n} rows': '{n}행', // i18n-ok
    '{done} of {count} statements': '문장 {count}개 중 {done}개', // i18n-ok
    'Copy as tab-separated text': '탭으로 나눈 글로 복사', // i18n-ok
    'Saved. Leave empty to keep it.': '저장됨. 비워 두면 그대로 둡니다.', // i18n-ok
    'Server key remembered: SHA256:{key}': '기억한 서버 키: SHA256:{key}', // i18n-ok
    'Connecting…': '연결하는 중…', // i18n-ok
    "The SSH server's key has changed since the first connection. Check with the server's administrator.": '처음 연결했을 때와 SSH 서버의 키가 다릅니다. 서버 관리자에게 확인하세요.', // i18n-ok
    "Couldn't connect.": '연결하지 못했습니다.', // i18n-ok
    'Connected in {ms} ms.': '{ms}ms 만에 연결했습니다.', // i18n-ok
    'This account can change data. Krillspace blocks such statements, but an account that can only read is safer.': '이 계정은 데이터를 바꿀 수 있습니다. Krillspace가 그런 문장을 막지만, 읽기만 되는 계정이 더 안전합니다.', // i18n-ok
    'Enter the SSH host and user.': 'SSH 호스트와 사용자를 넣으세요.', // i18n-ok
    'This database has no procedures.': '이 데이터베이스에는 프로시저가 없습니다.', // i18n-ok
    '{n} checked': '{n}개 체크함', // i18n-ok
    '{n} procedures may run.': '프로시저 {n}개를 실행할 수 있습니다.', // i18n-ok
    'From AI': 'AI가 쓴 것', // i18n-ok
    'Put the AI’s SQL in a new tab. Press Run to run it.': 'AI가 쓴 SQL을 새 탭에 넣었습니다. 실행을 눌러야 실행됩니다.', // i18n-ok
    'Data sources': '데이터 소스', // i18n-ok
    'The AI of this project can use only the data sources chosen here. The AI beside the Databases tab always uses the one data source picked there.':
      '이 업무의 AI는 여기서 고른 데이터 소스만 씁니다. 데이터베이스 탭 옆 AI 칸은 늘 그 탭에서 고른 데이터 소스 하나만 씁니다.', // i18n-ok
    'All data sources (including ones added later)': '모든 데이터 소스(나중에 더한 것도)', // i18n-ok
    'Only the checked data sources': '체크한 데이터 소스만', // i18n-ok
    'There are no data sources yet. Add them in the Databases tab first.': '아직 데이터 소스가 없습니다. 먼저 데이터베이스 탭에서 더하세요.', // i18n-ok
    'Check at least one data source, or choose all.': '데이터 소스를 하나 이상 체크하거나, 모두를 고르세요.', // i18n-ok
    'New folder': '새 폴더', // i18n-ok
    'New folder inside': '안에 새 폴더', // i18n-ok
    'Add a data source here': '여기에 데이터 소스 추가', // i18n-ok
    Rename: '이름 바꾸기', // i18n-ok
    'Delete the folder (its data sources move up)': '폴더 삭제(안의 데이터 소스는 위 폴더로)', // i18n-ok
    'Click again to delete': '한 번 더 누르면 삭제', // i18n-ok
    'Folder name': '폴더 이름', // i18n-ok
    'No data sources yet.': '아직 데이터 소스가 없습니다.', // i18n-ok
    Folder: '폴더', // i18n-ok
    '(Top level)': '(맨 위)', // i18n-ok
    'Show databases': '목록 불러오기', // i18n-ok
    'Pick from the list or type the name': '목록에서 고르거나 이름을 넣으세요', // i18n-ok
    'Pick a database ({n})': '데이터베이스 고르기({n}개)', // i18n-ok
    'No databases this account can open.': '이 계정으로 열 수 있는 데이터베이스가 없습니다.', // i18n-ok
    'Enter the host first.': '호스트를 먼저 넣으세요.', // i18n-ok
    'Enter a name, a host and a database.': '이름, 호스트, 데이터베이스를 넣으세요.', // i18n-ok
    'Enter a name and a host.': '이름과 호스트를 넣으세요.', // i18n-ok
    'Enter the organization.': '조직(org)을 넣으세요.', // i18n-ok
    Organization: '조직(org)', // i18n-ok
    'API token': 'API 토큰', // i18n-ok
    'Bucket (optional)': '버킷(비워도 됨)', // i18n-ok
    'Database (optional)': '데이터베이스(비워도 됨)', // i18n-ok
    'Show buckets': '목록 불러오기', // i18n-ok
    'Show the tags and fields': 'tag·field 보기', // i18n-ok
    'Use an API token that can only read buckets: InfluxDB 2.x can’t make a query read-only on its side. Krillspace blocks Flux that writes (to(), wideTo()) or reaches outside, but a read-only token is the sure way.':
      '버킷 읽기 권한만 있는 API 토큰을 쓰세요. InfluxDB 2.x는 서버 쪽에서 질의를 읽기 전용으로 묶을 수 없습니다. Krillspace가 쓰는 Flux(to(), wideTo())와 밖으로 나가는 Flux를 막지만, 읽기 전용 토큰이 가장 확실합니다.', // i18n-ok
    'Queries from the AI and plugins run as InfluxQL SELECT and SHOW only, sent so that the server refuses anything that writes.':
      'AI와 플러그인의 질의는 InfluxQL SELECT·SHOW만 실행되고, 서버가 쓰기를 거절하는 방식(GET)으로 보냅니다.', // i18n-ok
    'Blocked: only reading queries run on this InfluxDB data source (InfluxQL SELECT and SHOW without INTO; Flux without to(), outside imports or host and token arguments).':
      '막음: 이 InfluxDB 데이터 소스에서는 읽는 질의만 실행됩니다(InfluxQL은 INTO 없는 SELECT·SHOW, Flux는 to()·밖으로 나가는 import·host·token 인자 없이).', // i18n-ok
  }

  let lang = 'en'

  function tr(text, vars) {
    const base = lang === 'ko' && Object.prototype.hasOwnProperty.call(KO, text) ? KO[text] : text
    return vars ? base.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)) : base
  }

  async function load(call) {
    try {
      const r = await call('krillspace.locale', {})
      lang = r && r.lang === 'ko' ? 'ko' : 'en'
    } catch {
      lang = 'en'
    }
    return lang
  }

  function translatePage(root) {
    if (lang === 'en') return
    const has = (k) => Object.prototype.hasOwnProperty.call(KO, k)
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const v = n.nodeValue || ''
      const k = v.trim()
      if (k && has(k)) n.nodeValue = v.replace(k, () => KO[k])
    }
    for (const e of root.querySelectorAll('[title], [placeholder]')) {
      for (const a of ['title', 'placeholder']) {
        const k = e.getAttribute(a)
        if (k && has(k)) e.setAttribute(a, KO[k])
      }
    }
  }

  return { tr, load, translatePage, lang: () => lang, locale: () => (lang === 'ko' ? 'ko-KR' : 'en-US') }
})()

const tr = I18N.tr
