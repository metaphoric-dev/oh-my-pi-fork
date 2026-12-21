import { prompt } from "@oh-my-pi/pi-utils";
import guidedGoalInterviewPrompt from "../prompts/goals/guided-goal-interview.md" with { type: "text" };

/**
 * Render the `/guided-goal` interview kickoff for the TUI or an in-process SDK host.
 * RPC supports goal lifecycle operations but cannot start a guided interview.
 *
 * Enable `goal.enabled` in an unrestricted SDK session to register the `goal` tool.
 * If inactive, await `session.setActiveToolsByName([...session.getEnabledToolNames(), "goal"], { modeSwitch: true })`
 * so the model can call `goal create` even with a warm prompt cache.
 *
 * Send the result as a hidden developer message with `session.prompt(kickoff, { synthetic: true })`.
 * If streaming, queue `session.followUp(kickoff, undefined, { synthetic: true })` instead.
 * On cancellation or goal mode exit, remove `goal` from the current tools only if you added it.
 */
export function renderGuidedGoalInterview(initial?: string): string {
	return prompt.render(guidedGoalInterviewPrompt, { initial: initial?.trim() || undefined });
}
