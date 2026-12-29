// Fixed spoken receipts. Project instructions and tool results are never translated.
const replies = {
  zh: {
    web: '我联网查一下。', webFailed: '这次联网没查到可用资料，请稍后再试。',
    lookup: '我查一下。', checking: '我还在查这件事。', busy: '已有两项查询在进行，等一项查完再试。',
    lookupFailed: '这次没能核实。', cancelledLookup: '已取消这项查询。', missingLookup: '没找到这项查询。',
    start: '我来处理。', steer: '已补充要求。', queue: '已加入任务队列。', revised: '已更新排队任务。',
    stop: '已请求停止当前任务。', changed: '当前任务已变化，未执行这次操作。', stale: '排队任务已变化，未修改。',
    review: '请在输入框核对这条指令后发送。', readOnly: '这条是只读查看请求，其他操作请单独提出。',
    inspect: '我看一下。', later: '等当前任务结束，我再核对窗口。', which: '你想让我查看哪个窗口？',
    unavailable: '当前对话没有启用桌面工具，暂时无法核实窗口。',
    unverified: '这次没能核实窗口内容。请确认目标窗口可见，再让我查看。',
    rejected: '项目任务未能执行，请检查对话模型和权限。', failed: '任务执行出错，请查看星环对话里的错误信息。',
    aborted: '任务已中断。', cancelled: '当前任务已中止。', finished: '上一轮执行已经结束。',
    notice: '本轮已结束，详情见星环对话。', details: '完整内容请看项目对话。', pending: '本轮已结束，请在星环对话中核对排队任务。',
  },
  en: {
    web: 'Let me check online.', webFailed: 'I couldn’t get usable web results. Please try again later.',
    lookup: 'Let me check.', checking: 'I’m already checking that.', busy: 'Two checks are running. Try again when one finishes.',
    lookupFailed: 'I couldn’t verify that.', cancelledLookup: 'I cancelled that check.', missingLookup: 'I couldn’t find that check.',
    start: 'I’ll get started.', steer: 'I’ve added that.', queue: 'I’ve queued it.', revised: 'I’ve updated the queued task.',
    stop: 'I’ve sent a stop request.', changed: 'The current task changed, so I didn’t proceed.', stale: 'The queue changed, so I didn’t edit it.',
    review: 'Please check that instruction in the text box before sending it.', readOnly: 'This request is read-only. Please ask for other actions separately.',
    inspect: 'Let me check.', later: 'I’ll check the window after this task.', which: 'Which window should I check?',
    unavailable: 'Desktop tools are off in this chat, so I can’t check that window.',
    unverified: 'I couldn’t verify the window contents. Make sure it’s visible and ask me again.',
    rejected: 'I couldn’t run that task. Please check your model and permissions.', failed: 'The task failed. Check the chat for the error.',
    aborted: 'The task was interrupted.', cancelled: 'The task was stopped.', finished: 'The last task has ended.',
    notice: 'The task has ended. See the chat for details.', details: 'See the chat for the full answer.', pending: 'This run has ended. Please check the queue in the chat.',
  },
  yue: {
    web: '我上網查吓。', webFailed: '今次上網未查到可用資料，遲啲再試。',
    lookup: '等我查吓。', checking: '我仲查緊呢樣嘢。', busy: '已經有兩項查詢，等一項查完再試。',
    lookupFailed: '今次未查到。', cancelledLookup: '已經取消咗呢項查詢。', missingLookup: '搵唔到呢項查詢。',
    start: '我而家就做。', steer: '加咗你嘅要求。', queue: '排好隊喇。', revised: '排緊隊嗰個任務改好喇。',
    stop: '已經要求停止而家嘅任務。', changed: '而家個任務變咗，今次冇執行。', stale: '排緊隊嘅任務變咗，今次冇改。',
    review: '請喺輸入框睇清楚條指令先至發送。', readOnly: '呢個要求只係睇畫面，其他操作請另外提出。',
    inspect: '等我睇吓。', later: '做完手頭嘅任務，我再睇個視窗。', which: '你想我睇邊個視窗？',
    unavailable: '呢個對話冇開桌面工具，暫時睇唔到個視窗。',
    unverified: '今次睇唔清個視窗。請確認個視窗睇得到，再叫我睇吓。',
    rejected: '做唔到呢個任務，請檢查對話模型同權限。', failed: '執行任務嗰陣出咗錯，請睇對話入面嘅錯誤訊息。',
    aborted: '任務中斷咗。', cancelled: '而家個任務停咗。', finished: '上一輪結束咗。',
    notice: '今次任務結束咗，詳情請睇返對話。', details: '完整內容請睇返對話。', pending: '今次任務結束咗，請睇返對話入面排緊隊嘅任務。',
  },
  ja: {
    web: 'ネットで調べます。', webFailed: 'ネットで確認できませんでした。後でもう一度お試しください。',
    lookup: '確認します。', checking: 'すでに確認中です。', busy: '現在2件を確認中です。1件終わってからお試しください。',
    lookupFailed: '確認できませんでした。', cancelledLookup: 'この確認を中止しました。', missingLookup: 'その確認は見つかりません。',
    start: 'では、始めます。', steer: 'ご要望を追加しました。', queue: '順番待ちに追加しました。', revised: '待機中のタスクを更新しました。',
    stop: 'タスクの停止を要求しました。', changed: '実行中のタスクが変わったため、操作しませんでした。', stale: '待機中のタスクが変わったため、変更しませんでした。',
    review: '入力欄で指示を確認してから送信してください。', readOnly: 'この依頼は確認専用です。ほかの操作は別にご依頼ください。',
    inspect: '確認しますね。', later: '今のタスクが終わったら、ウィンドウを確認します。', which: 'どのウィンドウを確認しますか？',
    unavailable: 'このチャットではデスクトップ機能が無効なので、ウィンドウを確認できません。',
    unverified: '内容を確認できませんでした。対象のウィンドウを表示して、もう一度お試しください。',
    rejected: '実行できませんでした。モデルと権限をご確認ください。', failed: 'タスクでエラーが発生しました。詳しくはチャットをご確認ください。',
    aborted: 'タスクが中断されました。', cancelled: 'タスクが停止しました。', finished: '前のタスクは終了しました。',
    notice: 'タスクが終了しました。詳細はチャットをご確認ください。', details: '全文はチャットをご覧ください。', pending: '処理が終了しました。待機中のタスクをチャットでご確認ください。',
  },
  ko: {
    web: '인터넷에서 확인할게요.', webFailed: '검색 결과를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.',
    lookup: '확인해 볼게요.', checking: '이미 확인 중이에요.', busy: '두 건을 확인 중이에요. 한 건이 끝나면 다시 시도해 주세요.',
    lookupFailed: '확인하지 못했어요.', cancelledLookup: '이 조회를 취소했어요.', missingLookup: '해당 조회를 찾지 못했어요.',
    start: '바로 시작할게요.', steer: '요청 사항을 추가했어요.', queue: '대기열에 추가했어요.', revised: '대기 중인 작업을 수정했어요.',
    stop: '현재 작업의 중지를 요청했어요.', changed: '진행 중인 작업이 바뀌어서 실행하지 않았어요.', stale: '대기 중인 작업이 바뀌어서 수정하지 않았어요.',
    review: '입력란에서 지시 내용을 확인한 뒤 보내 주세요.', readOnly: '이 요청은 화면 확인 전용이에요. 다른 작업은 따로 요청해 주세요.',
    inspect: '확인해 볼게요.', later: '현재 작업이 끝나면 창을 확인할게요.', which: '어떤 창을 확인할까요?',
    unavailable: '이 대화에서는 데스크톱 도구가 꺼져 있어 창을 확인할 수 없어요.',
    unverified: '창 내용을 확인하지 못했어요. 해당 창이 보이는지 확인한 뒤 다시 요청해 주세요.',
    rejected: '작업을 실행하지 못했어요. 모델과 권한을 확인해 주세요.', failed: '작업 중 오류가 발생했어요. 오류 내용은 대화창에서 확인해 주세요.',
    aborted: '작업이 중단됐어요.', cancelled: '현재 작업이 중지됐어요.', finished: '이전 작업이 끝났어요.',
    notice: '작업이 끝났어요. 자세한 내용은 대화창에서 확인해 주세요.', details: '전체 내용은 대화창에서 확인해 주세요.', pending: '작업이 끝났어요. 대화창에서 대기 중인 작업을 확인해 주세요.',
  },
};

export function taskReplies(language) {
  return Object.hasOwn(replies, language) ? replies[language] : replies.zh;
}

export function taskNotice(language) {
  return taskReplies(language).notice;
}
