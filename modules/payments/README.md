# payments

토스페이먼츠 결제. **포트폴리오는 테스트 키(`test_sk_`, `test_ck_`)로만** 쓴다. 테스트 결제는 실제로 돈이 나가지 않는다.
라이브 키를 넣으면 `allowLive: true` 없이는 시작하지 않는다.

## 흐름
1. `POST /api/orders` → `createOrder`: 장바구니(상품 코드·수량)만 받고 **금액은 서버가 상품 가격으로 계산**
2. 브라우저: 토스 SDK로 결제창 (`@tosspayments/tosspayments-sdk`, 클라이언트 키 사용)
   ```ts
   const payment = (await loadTossPayments(clientKey)).payment({ customerKey });
   await payment.requestPayment({ method: "CARD", amount: { currency: "KRW", value: amount }, orderId: orderNumber, orderName,
     successUrl: `${location.origin}/checkout/success`, failUrl: `${location.origin}/checkout/fail` });
   ```
3. 성공 페이지 `?paymentKey&orderId&amount` → `confirmPayment`: 주문 금액과 비교 후 토스 승인 → `PAID`
4. 웹훅 `POST /api/payments/webhook` → `tossWebhookHandler`: 3단계가 끊긴 경우(창 닫힘·네트워크)를 복구
5. 관리자 취소 → `cancelOrder` (rbac로 권한 확인 후)

## 안전장치 (전부 테스트로 확인)
- 브라우저에서 금액을 바꾸면 토스에 요청하지 않고 거부
- 새로고침·중복 클릭: 멱등 키(`confirm-<주문번호>`)로 한 번만 승인, 같은 결과 응답
- 남의 주문 승인 시도 → 404
- 카드 거절 → `FAILED` + 토스 안내 문구 그대로 표시
- 네트워크 장애·토스 500 → **결과를 모르므로 `PENDING` 유지**(실제로는 결제됐을 수 있음) → 웹훅·재조회로 확정
- 웹훅 본문은 믿지 않고 `paymentKey`로 토스에 다시 조회한 결과만 반영. 금액이 다른 결제는 `PAID`로 바꾸지 않음
- 승인과 웹훅이 동시에 와도 상태 조건부 갱신으로 한쪽만 반영
- 오래된 미결제 주문: `expireStaleOrders`를 Vercel Cron으로 주기 실행

## 주의 (확신도: 중간)
- SDK 함수 이름·옵션은 버전마다 바뀌었다(v1 결제창 → v2 통합 SDK). 연결할 때 토스 개발자센터 문서로 확인.
- 이 모듈은 가짜 토스 서버로 테스트했다. 실제 테스트 키로 한 번 결제해 보는 것을 배포 체크리스트에 넣는다.
- 부분 취소, 가상계좌(입금 대기), 정기 결제(빌링)는 없다.
