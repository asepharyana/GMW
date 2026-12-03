import { type CSSProperties, useEffect, useRef, useState } from "react"

/**
 * The assistant's Live2D character.
 *
 * WHY THE CORE IS A SCRIPT TAG AND NOT AN IMPORT: Cubism Core is Live2D's
 * proprietary runtime — it is "Redistributable Code" under their Proprietary
 * Software License, not an npm dependency we can vendor into the bundle. It
 * installs a `Live2DCubismCore` global, and `pixi-live2d-display/cubism4` reads
 * that global at module scope. So the order is fixed: load the script, THEN
 * dynamically import the library. Importing the library first throws at import
 * time with "Live2DCubismCore is not defined", which is the failure this
 * component exists to avoid.
 *
 * WHY EVERYTHING IS LAZY: pixi.js 6 plus the Cubism runtime is roughly 700 kB
 * of JavaScript and a WebGL context. Most visitors never open the panel, so the
 * whole thing loads on first open, not on mount. The stage renders nothing
 * until then.
 *
 * LICENCE: the model is Live2D's official "Haru" sample, used under the Live2D
 * Free Material License Agreement and the Cubism Sample Data Terms of Use (see
 * `public/live2d/haru/LICENSE-live2d.txt`). It is free for commercial and
 * non-commercial use by a General User or Small-Scale Enterprise (annual sales
 * under ¥10M). If GMW ever exceeds that, or the character is replaced, both
 * files must be re-checked.
 */

export type Live2DMood = "idle" | "typing" | "thinking" | "error"

const CORE_URL = "/live2d/core/live2dcubismcore.min.js"
const MODEL_URL = "/live2d/haru/haru_greeter_t03.model3.json"

/**
 * Haru's expression files, mapped to the states the panel actually has.
 *
 * These were read from the `.exp3.json` files rather than guessed: F01 opens
 * the mouth a little (listening), F06 widens the eyes and lifts the brows
 * (working on something), F08 pulls the brows and mouth down (something is
 * wrong). `idle` deliberately maps to `null` — the model's own idle motion is a
 * better neutral face than any static expression, and setting one would fight
 * the motion for the same parameters.
 */
const EXPRESSION: Record<Live2DMood, string | null> = {
	idle: null,
	typing: "f00",
	thinking: "f05",
	error: "f07",
}

/**
 * Framing, in fractions of the stage box.
 *
 * `ZOOM` scales the model so the stage shows a bust instead of a full body at
 * postage-stamp size. `OFFSET_Y` then slides the model DOWN so its head lands
 * in the visible box: the model's origin is its centre, and its head is at the
 * top of a 1:1.875 portrait, so without the offset the stage crops to the
 * character's legs. These two numbers were set by eye against the real model —
 * changing the stage height without re-checking them re-crops the character.
 */
const ZOOM = 2.0
const OFFSET_Y = 0.46

type PixiModule = typeof import("pixi.js")
type Live2DModule = typeof import("pixi-live2d-display/cubism4")

let runtime: Promise<{ pixi: PixiModule; live2d: Live2DModule }> | null = null

/**
 * Loads the Cubism core, then pixi, then the Live2D bindings — once per page.
 *
 * The promise is cached including its failure: retrying a failed core load on
 * every open would re-run a 200 kB download each time the panel is toggled.
 */
function loadRuntime() {
	if (runtime) return runtime

	runtime = (async () => {
		await new Promise<void>((resolve, reject) => {
			if ((window as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
				resolve()
				return
			}
			const script = document.createElement("script")
			script.src = CORE_URL
			script.async = true
			script.onload = () => resolve()
			script.onerror = () =>
				reject(new Error("Live2D Cubism Core could not be loaded."))
			document.head.appendChild(script)
		})

		// Sequential on purpose: the cubism4 module touches the core global at
		// import time, so it cannot be in the same `Promise.all` as the script.
		const pixi = await import("pixi.js")
		const live2d = await import("pixi-live2d-display/cubism4")
		live2d.Live2DModel.registerTicker(pixi.Ticker)

		return { pixi, live2d }
	})()

	return runtime
}

/**
 * The stage the character stands on.
 *
 * The canvas is sized by CSS and the renderer by `ResizeObserver`, so the model
 * keeps its framing when the panel is resized or the phone rotates.
 */
export function Live2DAvatar({ mood }: { mood: Live2DMood }) {
	const hostRef = useRef<HTMLDivElement>(null)
	/**
	 * `reset` is the expression manager's own `resetExpression()`, not
	 * `expression(undefined)` — the latter sets a RANDOM expression, which is the
	 * opposite of what "go back to idle" means.
	 */
	const modelRef = useRef<{
		expression: (id?: string | number) => Promise<boolean>
		reset: () => void
	} | null>(null)
	const [status, setStatus] = useState<"loading" | "ready" | "failed">(
		"loading",
	)

	// Mount the renderer once. `mood` is deliberately NOT a dependency — tearing
	// down a WebGL context and reloading a 2.6 MB model because the reader
	// started typing would be a visible stall.
	useEffect(() => {
		const host = hostRef.current
		if (!host) return

		let disposed = false
		const cleanup: Array<() => void> = []
		let app: {
			destroy: (removeView?: boolean, options?: object) => void
		} | null = null
		let model: {
			destroy: () => void
			expression: (id?: string | number) => Promise<boolean>
			focus: (x: number, y: number, instant?: boolean) => void
			scale: { set: (x: number, y?: number) => void }
			position: { set: (x: number, y: number) => void }
			anchor: { set: (x: number, y?: number) => void }
			width: number
			height: number
		} | null = null

		void (async () => {
			try {
				const { pixi, live2d } = await loadRuntime()
				if (disposed) return

				const stage = new pixi.Application({
					backgroundAlpha: 0,
					antialias: true,
					resolution: Math.min(window.devicePixelRatio, 2),
					autoDensity: true,
				})
				app = stage
				host.appendChild(stage.view as HTMLCanvasElement)

				const loaded = await live2d.Live2DModel.from(MODEL_URL, {
					// The panel is a chat surface, not a playground: pointer
					// interaction would make the model react to taps meant for the
					// transcript. Focus tracking is wired manually below.
					autoInteract: false,
				})
				if (disposed) {
					loaded.destroy()
					return
				}
				model = loaded
				modelRef.current = {
					expression: (id) => loaded.expression(id),
					reset: () =>
						(
							loaded.internalModel.motionManager.expressionManager as
								| { resetExpression?: () => void }
								| undefined
						)?.resetExpression?.(),
				}

				stage.stage.addChild(loaded as never)
				loaded.anchor.set(0.5, 0.5)

				const layout = () => {
					const width = host.clientWidth
					const height = host.clientHeight
					if (width === 0 || height === 0) return
					stage.renderer.resize(width, height)
					// `loaded.height` is the model's height AT ITS CURRENT SCALE, so
					// dividing by it makes `fit` non-idempotent: the first call scales
					// the model, the second reads the new (smaller) height and scales it
					// up again. ResizeObserver fires more than once, so that compounding
					// blew the model up ~10x and pushed the head out of frame. The
					// unscaled height is the only stable denominator.
					const scale = (height / loaded.internalModel.originalHeight) * ZOOM
					loaded.scale.set(scale)
					loaded.position.set(width / 2, height / 2 + height * OFFSET_Y)
				}
				layout()

				const observer = new ResizeObserver(layout)
				observer.observe(host)
				// The cleanup below needs the observer; storing it on the host node
				// would be a leak-by-convention, so it is captured in the closure and
				// released through this list.
				cleanup.push(() => observer.disconnect())

				const onPointerMove = (event: PointerEvent) => {
					const box = host.getBoundingClientRect()
					if (box.width === 0) return
					// Coordinates are passed in the stage's own space. `focus()`
					// normalises them against the model's original size, so the head
					// turns toward the pointer regardless of the crop.
					model?.focus(event.clientX - box.left, event.clientY - box.top)
				}
				window.addEventListener("pointermove", onPointerMove, { passive: true })
				cleanup.push(() =>
					window.removeEventListener("pointermove", onPointerMove),
				)

				setStatus("ready")
			} catch {
				if (!disposed) setStatus("failed")
			}
		})()

		return () => {
			disposed = true
			for (const fn of cleanup) fn()
			modelRef.current = null
			model?.destroy()
			app?.destroy(true, { children: true })
		}
	}, [])

	// Expression swaps are cheap and idempotent, so they run on every mood
	// change. `null` hands the face back to the idle motion.
	useEffect(() => {
		const model = modelRef.current
		if (!model) return
		const id = EXPRESSION[mood]
		if (id === null) {
			model.reset()
			return
		}
		void model.expression(id)
	}, [mood, status])

	return (
		<div
			ref={hostRef}
			className="live2d-stage"
			data-status={status}
			style={{ "--live2d-height": "12rem" } as CSSProperties}
		>
			{status === "loading" && <p className="live2d-note">Memuat karakter…</p>}
			{status === "failed" && (
				<p className="live2d-note">
					Karakter tidak bisa dimuat. Chat tetap bisa dipakai.
				</p>
			)}
		</div>
	)
}
