'use client'

import { Icon } from '@/components/icons'
import { TutorialImage } from '@/components/guides/TutorialImage'
import { guides } from '@/data/guides'
import { useDialog } from '@/lib/use-dialog'
import { useApp } from '@/state/AppState'

export function GuideModal({ id }: { id: string }) {
  const { closeGuide } = useApp()
  const guide = guides.find((item) => item.id === id) ?? guides[0]
  const panelRef = useDialog<HTMLElement>(true, closeGuide, false)

  if (!guide) return null

  return (
    <>
      <div className="modal-backdrop" onClick={closeGuide} />
      <section ref={panelRef} className="guide-modal card" role="dialog" aria-modal="true" aria-label={guide.title} tabIndex={-1}>
        <button type="button" className="modal-close" aria-label="Close guide" onClick={closeGuide}>
          <Icon name="close" />
        </button>
        <div className="guide-modal-media">
          <TutorialImage id={guide.id} alt={guide.title} animate="always" />
        </div>
        <div className="guide-modal-copy">
          <div className="eyebrow">Quick guide · {guide.duration}</div>
          <h2>{guide.title}</h2>
          <p>{guide.desc}</p>
          <ol>
            {guide.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <button type="button" className="btn soft" onClick={closeGuide}>
            Got it
          </button>
        </div>
      </section>
    </>
  )
}
