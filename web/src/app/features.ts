import type { FeatureId } from '../lib/types';

/** The tabs a user can switch off, with the one copy of their Dutch name and explanation (Meer › Onderdelen, the first-sign-in step). */
export const FEATURES: { id: FeatureId; name: string; explanation: string }[] = [
  { id: 'overzicht', name: 'Overzicht', explanation: 'Zie per maand, kwartaal of jaar wat je verdient, uitgeeft en spaart, per categorie.' },
  { id: 'planning', name: 'Planning', explanation: 'Zie hoe elke komende maand eindigt, met terugkerende posten, budgetten en waarschuwingen vooraf.' },
  { id: 'vorderingen', name: 'Vorderingen', explanation: 'Hou bij wie je nog geld schuldig is nadat je voor anderen betaalde, en wanneer het terugkomt.' },
  { id: 'vermogen', name: 'Vermogen', explanation: 'Zie wat je spaart en belegt, en hoeveel dat groeit los van wat je zelf inlegt.' },
];

/** The feature a notification type belongs to. Keep in step with `Type.Feature` in server/internal/notify/types.go. */
export const featureOfType: Record<string, FeatureId> = {
  rood: 'planning',
  buffer: 'planning',
  week: 'overzicht',
  month: 'overzicht',
  receivables: 'vorderingen',
};
