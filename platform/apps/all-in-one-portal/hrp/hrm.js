// AX-HRP HRM 인사행정 화면 동작(출퇴근 타각, 급여 정산, 사원 필터)을 처리한다.
setInterval(() => {
  const clock = document.getElementById('clock-display');
  if (clock) clock.textContent = new Date().toTimeString().split(' ')[0];
}, 1000);

async function punchAttendance(type) {
  const r = await hrpFetch('/attendance/punch', {
    method: 'POST',
    body: JSON.stringify({ empNo: 'EMP-2026-005', punchType: type === 'IN' ? 'CHECK_IN' : 'CHECK_OUT', workType: 'OFFICE' })
  });
  alert(r.ok ? `[근태 기록 성공]\n${r.body.punchType} · ${r.body.timestamp}` : `근태 기록 실패\n${r.reason}`);
}

async function triggerErpPayrollSlip() {
  const r = await hrpFetch('/payroll/settle', { method: 'POST', body: JSON.stringify({ paymentYm: '2026-11', autoCreateErpSlip: true }) });
  alert(r.ok ? `급여 정산 완료\n전표번호 ${r.body.erpSlipNo || '미발행'}` : `급여 정산 실패\n${r.reason}`);
}

function filterEmp(dept) {
  alert(dept + ' 부서 임직원 필터가 적용되었습니다.');
}
