/** The sample documents with formulas of the Markdown preview stories. */
import type { BlockAnswer } from '../src/shared/markdown/blocks/block-renderer'
import { RenderGuard } from '../src/shared/markdown/blocks/render-guard'
import {
  WorkerRenderer,
  type BlockWorker,
} from '../src/shared/markdown/blocks/worker-renderer'

/** Each kind of formula that the preview draws. */
export const formulas = String.raw`# Formulas

The roots of $ax^2 + bx + c = 0$ are $x_1$ and $x_2$, and $\sqrt{b^2 - 4ac}$ tells their kind. A line can hold $\frac{a}{b}$, $\sum_{i=1}^n i$ and $\mathbb{R} \subset \mathbb{C}$.

$$x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}$$

$$
\left( \begin{matrix} a & b \\ c & d \end{matrix} \right)
\left[ \frac{\displaystyle\sum_{i=1}^{n} i^2}{\displaystyle\int_0^\infty e^{-x^2}\,dx} \right]
$$

${'```'}math
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \times \mathbf{B} &= \mu_0 \mathbf{J} + \mu_0 \varepsilon_0 \frac{\partial \mathbf{E}}{\partial t}
\end{aligned}
${'```'}

$$f(n) = \begin{cases} n / 2 & \text{if } n \text{ is even} \\ 3n + 1 & \text{else} \end{cases} \tag{1}$$

$$\begin{array}{|l|c|r|} \hline a & b & c \\ \hline 100 & 200 & 300 \\ \hline \end{array}$$

$$\cancel{x} + \bcancel{y} + \xcancel{z} + \boxed{E = mc^2} + \fbox{text} + \colorbox{yellow}{$q$}$$

$$\overbrace{a + b + c}^{n} \quad \underbrace{x + y}_{m} \quad \widehat{abc} \quad \vec{v} \quad \overline{AB} \quad \xrightarrow{f}$$

$$\sum_{\mathclap{1 \le i \le n}} a_i \quad \mathcal{L}\,\mathfrak{g}\,\mathsf{Sans}\,\mathtt{Mono}\,\mathbf{Bold}\,\mathrm{Roman}\,\boldsymbol{\alpha\beta}$$

$$a = b \\ c = d$$

| Name | Formula | Price |
| ---- | ------- | ----- |
| Area | $\pi r^2$ | $5 |
| Edge | $2 \pi r$ | $10 |

An error stays in its place: $\frac{a$ and

$$\notacommand{x}$$

A price of $5 or $10, and a variable such as $HOME/$USER, stay text.
`

/** A renderer whose worker gives `answer` for each formula. */
export function fakeBlocks(answer: BlockAnswer) {
  return new WorkerRenderer(() => {
    const worker: BlockWorker = {
      postMessage() {
        setTimeout(() =>
          worker.onmessage?.({
            data: { kind: 'done', answer },
          } as MessageEvent),
        )
      },
      terminate() {},
      onmessage: null,
      onerror: null,
    }
    return worker
  }, new RenderGuard())
}
