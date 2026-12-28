// Browser entry: wires the flow to the page. All logic and rendering live in tested modules; this file only binds
// events. The page never holds a key: the buyer's own wallet signs, when the buyer clicks.
import { type Eip1193, createFlow } from './flow.ts';
import { renderApp } from './view.ts';

const root = document.getElementById('app');
if (root !== null) {
  const injected = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  const flow = createFlow({
    fetch: (input, init) => fetch(input, init),
    wallet: injected ?? null,
    // Recording mode (28 Dec 2026): the server marks the page with RECORDING=on, for the public video.
    recording: root.dataset.recording === 'on',
    onChange: (state) => {
      root.innerHTML = renderApp(state);
    },
  });
  root.innerHTML = renderApp(flow.state);
  // R2: the reference data beside each call (Base mainnet, read-only), again whenever a call's status is read.
  void flow.loadReference();

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    switch (target?.getAttribute('data-action')) {
      case 'connect':
        void flow.connect();
        break;
      case 'quote':
        void flow.quote();
        break;
      case 'pay':
        void flow.pay();
        break;
      case 'refresh':
        void flow.refresh().then(() => flow.loadReference());
        break;
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.getAttribute('data-action') === 'attest') {
      flow.setAttested(target.checked);
    }
    // The stock picker (12 Dec 2026): the flow takes only a stock on its list.
    if (target instanceof HTMLSelectElement && target.getAttribute('data-action') === 'stock') {
      flow.setStock(target.value);
    }
  });

  root.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.getAttribute('data-action') !== 'lookup') return;
    event.preventDefault();
    const input = form.elements.namedItem('callId');
    if (input instanceof HTMLInputElement) void flow.lookup(input.value).then(() => flow.loadReference());
  });
}
