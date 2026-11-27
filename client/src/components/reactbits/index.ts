import type { ComponentProps } from 'react';

import AnimatedList from './AnimatedList';
import BlurText from './BlurText';
import BorderGlow from './BorderGlow';
import ClickSpark from './ClickSpark';
import CodeSlots from './CodeSlots';
import ElasticSlider from './ElasticSlider';
import GlassSurface from './GlassSurface';
import GradientText from './GradientText';
import Particles from './Particles';
import RubberSegment from './RubberSegment';
import ShinyText from './ShinyText';
import SoftAurora from './SoftAurora';
import SpecularButton from './SpecularButton';
import SplitText from './SplitText';
import SpotlightCard from './SpotlightCard';
import SwipeToast from './SwipeToast';
import VoicePill from './VoicePill';

export {
  SoftAurora,
  Particles,
  SplitText,
  GradientText,
  BlurText,
  ShinyText,
  GlassSurface,
  SpotlightCard,
  BorderGlow,
  SpecularButton,
  ClickSpark,
  RubberSegment,
  CodeSlots,
  VoicePill,
  ElasticSlider,
  SwipeToast,
  AnimatedList,
};

export type { SoftAuroraProps } from './SoftAurora';
export type {
  ParticlesShape,
  ParticlesHoverEffect,
  ParticlesDrift,
  ParticlesProps,
} from './Particles';
export type { SplitTextEffect, SplitTextProps } from './SplitText';
export type { GradientTextProps } from './GradientText';
export type {
  BlurTextEffect,
  BlurTextStaggerFrom,
  BlurTextTrigger,
} from './BlurText';
export type BlurTextProps = ComponentProps<typeof BlurText>;
export type { ShinyTextProps } from './ShinyText';
export type {
  GlassSurfaceChannel,
  GlassSurfaceRenderer,
  GlassSurfaceBackdrop,
  GlassSurfaceProps,
} from './GlassSurface';
export type { SpotlightShape, SpotlightCardProps } from './SpotlightCard';
export type BorderGlowProps = ComponentProps<typeof BorderGlow>;
export type { SpecularButtonSize, SpecularButtonProps } from './SpecularButton';
export type {
  ClickSparkShape,
  ClickSparkEasing,
  ClickSparkProps,
  ClickSparkHandle,
} from './ClickSpark';
export type {
  RubberSegmentSize,
  RubberSegmentItem,
  RubberSegmentProps,
} from './RubberSegment';
export type { CodeSlotsStatus, CodeSlotsProps } from './CodeSlots';
export type {
  VoicePillShape,
  VoicePillMode,
  VoicePillSource,
  VoicePillStopReason,
  VoicePillProps,
} from './VoicePill';
export type { ElasticSliderProps } from './ElasticSlider';
export type {
  SwipeToastCloseReason,
  SwipeToastFuse,
  SwipeToastPhase,
  SwipeToastProps,
} from './SwipeToast';
export type {
  AnimatedListEntry,
  AnimatedListItem,
} from './AnimatedList';
export type AnimatedListProps = ComponentProps<typeof AnimatedList>;
