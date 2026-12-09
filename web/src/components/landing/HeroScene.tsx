import type { CSSProperties, ReactNode } from 'react';
import { clsx } from 'clsx';
import { Laptop, Phone, useTilt } from './Devices';
import { CommandCenterMock, ParentPhoneMock, FloatChip } from './Mocks';
import { Sparkles, CheckCircle2 } from '../icons';
import { Bus } from './icons';

/** One depth layer: translateZ on the outer element, the gentle float on the inner one. */
function Layer({ z, className, float, children }: { z: number; className?: string; float?: string; children: ReactNode }) {
  return (
    <div className={clsx('lp-z absolute', className)} style={{ '--z': `${z}px` } as CSSProperties}>
      <div className={clsx('lp-float', float)}>{children}</div>
    </div>
  );
}

/**
 * The hero's 3D moment: the principal's command center on a laptop, with the parent
 * phone and live moments from the school day floating at different depths. It turns
 * gently towards the pointer. CSS 3D only (transform and opacity), no WebGL.
 */
export function HeroScene() {
  const { area, target } = useTilt<HTMLDivElement>(6);
  return (
    <div ref={area} className="lp-scene relative mx-auto w-full max-w-[620px] pb-16 pt-8 sm:pb-20" aria-label="Preview of the Owlbrain principal command center and parent app" role="img">
      <div ref={target} className="lp-tilt lp-hero-tilt lp-3d relative">
        <div className="lp-z" aria-hidden>
          <Laptop>
            <CommandCenterMock />
          </Laptop>
        </div>

        <Layer z={90} float="lp-float-b" className="-bottom-14 -right-2 sm:-bottom-16 sm:-right-6">
          <div className="origin-bottom-right scale-[0.52] sm:scale-[0.7]" aria-hidden>
            <Phone>
              <ParentPhoneMock />
            </Phone>
          </div>
        </Layer>

        <Layer z={140} className="-top-6 left-2 sm:-left-8 sm:top-10">
          <FloatChip icon={<Sparkles />} title="Ask: who is absent today?" sub="16 learners · 4 need a call" />
        </Layer>

        <Layer z={110} float="lp-float-c" className="-bottom-12 left-0 hidden min-[420px]:block sm:-left-10 sm:bottom-6">
          <FloatChip tone="ok" icon={<CheckCircle2 weight="fill" />} title="KES 8,500 received" sub="M-Pesa · receipt R-0192" />
        </Layer>

        <Layer z={170} float="lp-float-b" className="-top-10 right-6 hidden lg:block">
          <FloatChip tone="warn" icon={<Bus />} title="Bus 2 · 34 of 36 on board" sub="Arriving 7:35 am" />
        </Layer>
      </div>
    </div>
  );
}
