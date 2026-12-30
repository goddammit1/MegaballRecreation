// Facade for the post-match player rating system.
// Uses the validated Value network (nn_value.js) when loaded, with transparent
// fallback to the analytical static evaluator (static_value.js).
import { createActionLog } from './action_log.js';
import { createStaticValueProvider, evaluateStaticState } from './static_value.js';
import { createNNValueProvider, loadNNValueProvider, VALUE_WEIGHTS_SHA } from './nn_value.js';
import { computeMatchRatings, scoreToRating, DEFAULT_SCORER_CONFIG } from './scorer.js';

export {
  createActionLog,
  createStaticValueProvider,
  evaluateStaticState,
  createNNValueProvider,
  loadNNValueProvider,
  VALUE_WEIGHTS_SHA,
  computeMatchRatings,
  scoreToRating,
  DEFAULT_SCORER_CONFIG
};

let activeProvider = null;

export function setDefaultValueProvider(provider) {
  if (provider && typeof provider.evaluateState !== 'function') {
    throw Error('StateValueProvider must expose evaluateState(snapshot, team)');
  }
  activeProvider = provider || null;
}

export function getDefaultValueProvider() {
  if (!activeProvider) {
    activeProvider = createStaticValueProvider();
  }
  return activeProvider;
}

/**
 * Loads and verifies the NN Value provider, activating it as the default.
 * Falls back cleanly to the static provider if weights are missing or invalid.
 */
export async function initRatingValueProvider(readBytes, options = {}) {
  try {
    const provider = await loadNNValueProvider(readBytes, options);
    setDefaultValueProvider(provider);
    return { provider, source: 'nn', error: null };
  } catch (error) {
    console.warn('Rating value network unavailable, using static fallback:', error);
    const fallback = createStaticValueProvider();
    setDefaultValueProvider(fallback);
    return { provider: fallback, source: 'static', error };
  }
}

export function createRatingEngine({ valueProvider = null, scorerConfig = DEFAULT_SCORER_CONFIG } = {}) {
  const actionLog = createActionLog();
  return {
    actionLog,
    onKickoff(players) {
      actionLog.onKickoff(players);
    },
    onStep(events, arena, flags) {
      actionLog.onStep(events, arena, flags);
    },
    onGoal(concedingTeam, arena, goalRecord) {
      actionLog.onGoal(concedingTeam, arena, goalRecord);
    },
    evaluate({ playerEntries, score, meta }) {
      const provider = valueProvider ?? getDefaultValueProvider();
      return computeMatchRatings({
        playerEntries,
        score,
        actionLog,
        valueProvider: provider,
        meta,
        config: scorerConfig
      });
    }
  };
}
