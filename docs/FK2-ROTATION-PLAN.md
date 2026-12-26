# FK2 — Rotation de clés : brancher le credential pool d'Hermes sur l'api_guard de Kore

Greffe n°2 de l'étude Hermes↔Kore. Objectif : le `ApiGuardMiddleware` de Kore
(mono-fournisseur Zhipu, rotation intra-provider par index) consomme le pool
multi-clés d'Hermes (2 clés NVIDIA NIM + fallback OpenRouter, prouvé sous charge).

## 1. Format des deux pools (constat d'analyse)

| | Kore `config/api_pool.json` | Hermes `~/.hermes/auth.json` → `credential_pool` |
|---|---|---|
| Racine | `{ default_cooldown_ms, providers: { <name>: [...] } }` | `{ ... , credential_pool: { <provider>: [...] } }` |
| Entrée | `{ id, key }` (minimal) | `PooledCredential` riche : `id, label, auth_type, priority, source, access_token, refresh_token, last_status, last_status_at, last_error_code, last_error_reset_at, base_url, request_count, model_cooldowns, extra…` |
| Champ clé | `key` | `access_token` (API key ou OAuth) |
| Sélection | `getActiveKey()` par `currentIndices[provider]` (round-robin index) | `select()` : trie par `priority` (fill_first par défaut; stratégies `round_robin`, `random`, `least_used`), filtre `last_status == exhausted/dead` |
| Cooldown | Global `default_cooldown_ms` (60 s), en mémoire, sleep entre retries | Par entrée, persisté : 401→5 min, 429/billing→1 h, reset_at serveur prioritaire ; `mark_exhausted_and_rotate()` |
| Bascule provider | `executeWithRetry(['zhipu','gemini'])` quand toutes les clés d'un provider sont en 429/503 | Multi-provider par construction (pool par provider) + fallback OpenRouter configuré |

**Verdict : formats incompatibles tel quel.** Le loader Kore (`loadKeyPool`,
`api_guard_middleware.ts:101`) attend `providers.<p> = [{id,key}]` et ignore tout
le reste ; Hermes liste des objets riches avec la clé dans `access_token` et la
santé dans `last_status`. Un fichier `auth.json` brut ne se charge pas dans Kore
(`parsed.providers` absent → `this.keys = {}` → `[API_GUARD_FATAL] No keys`).

## 2. Mapping nécessaire (implémenté dans `config/kore-api-pool-hermes-format.json`)

```
auth.json credential_pool.nvidia[*]          api_pool.json providers.nvidia[*]
─────────────────────────────────────         ─────────────────────────────────
access_token                        ────────► key
id (uuid hex) ou label              ───────► id
(priorité d'apparition dans la      ───────► ordre du tableau (= ordre de
 liste = priority croissant)             rotation de rotateKey)
last_status/last_error_*/cooldowns  ───────►  DROPPÉ (Kore recrée l'état en
                                          mémoire : currentIndices + cooldownPeriodMs)
auth_type/source/base_url           ───────► DROPPÉ (Kore ne fait que du Bearer
                                          header via callZhipu-style)
```

Le fichier `config/kore-api-pool-hermes-format.json` est **au format Kore**
(pré-traduit), avec 2 clés NIM factices marquées `EXAMPLE_FAKE` + un provider
`openrouter` pour le fallback — directement consommable par `loadKeyPool`.

## 3. Branchement concret (2-3 lignes de config, zéro code)

```bash
# 1. Brancher le pool (une seule variable d'environnement, aucune modification de code)
export KORE_API_POOL_PATH=/root/hermes-kore-fusion/config/kore-api-pool-hermes-format.json
# (sinon copier le fichier vers config/api_pool.json du cwd Kore)

# 2. Étendre la chaîne cross-provider (src/utils/agent_loop.ts:88) :
export LLM_PROVIDER_FALLBACK_CHAIN='nvidia,openrouter'   # si externalisée un jour
# Aujourd'hui c'est une constante: changer la ligne en
#   export const LLM_PROVIDER_FALLBACK_CHAIN = ["nvidia", "openrouter"];
```

⚠️ **Prérequis code (voir §5)** : Kore n'a pas de client NIM/OpenRouter. Le
branchement complet = la ligne `LLM_PROVIDER_FALLBACK_CHAIN` ci-dessus **plus**
une fonction `callNvidia(apiKey, prompt)` dans `src/utils/llm_client.ts`
(`https://integrate.api.nvidia.com/v1/chat/completions`, Bearer, format
OpenAI-compat — même wire format que Zhipu, se copie sur `callZhipu` en
changeant l'URL et le modèle).

## 4. Scénario de test — 429 simulé → bascule

1. Copier le pool factice : `export KORE_API_POOL_PATH=$PWD/config/kore-api-pool-hermes-format.json`
2. Lancer un appel via `executeWithRetry(['nvidia','openrouter'], …)`.
3. Forcer un 429 sur `nim-key-1` (proxy mock ou clé révoquée `nvapi-XXX` → NIM répond 401/429).
4. **Attendu** (logs `[API_GUARD]`) :
   - `Rate limit hit (429) on attempt 1` → `rotateKey('nvidia')` → `Swapped API credential key index to: [1]` → retry avec `nim-key-2` (rotation intra-provider d'abord) ;
   - si `nim-key-2` 429 aussi : `all nvidia keys exhausted — switching provider to openrouter` → appel OpenRouter ;
   - `retryAccumulator` contient `api_key_id_from: nim-key-1-EXAMPLE-FAKE`, `api_key_id_to: nim-key-2-EXAMPLE-FAKE`, `cooldown_ms: 60000`, `provider: nvidia`.
5. **Critère de succès** : la requête aboutit sans `[API_GUARD_FATAL]`, et les logs
   `api_key_id_from→api_key_id_to` prouvent que les DEUX clés du pool Hermes ont
   été consommées (rotation) avant bascule provider.

## 5. Ce qu'il faudrait changer dans api_guard si le mapping n'est pas direct

Option A — **traduction à la volée (recommandée pour la greffe live)** :
dans `loadKeyPool()`, si `parsed.providers` est absent mais
`parsed.credential_pool` présent (format Hermes), traduire :
`Object.entries(parsed.credential_pool).map(([p, entries]) => [p, entries.map(e => ({id: e.label || e.id, key: e.access_token}))])`.
~10 lignes, rétro-compatible, aucun impact sur la rotation.

Option B — **pont process** : script `hermes-pool-export.ts` qui lit
`~/.hermes/auth.json` (lecture seule), applique le mapping §2, écrit
`config/api_pool.json`. À cron-iser si les clés Hermes tournent (OAuth refresh).
Avantage : zéro modification de Kore ; inconvénient : pas de sync des cooldowns
(Hermes marque `exhausted` + reset_at ; Kore les réessaierait après son propre
cooldown 60 s).

Option C — **consommer le cooldown Hermes** : en plus de A, mapper
`last_status=='exhausted' && last_error_reset_at > now` vers l'éviction
temporaire de la clé au chargement (Kore n'a pas de cooldown par clé : ajouter
`cooldownUntil: Record<keyId, number>` filtré dans `getActiveKey()` serait
l'extension naturelle — ~15 lignes, worthwhile si partage à long terme).

Rappel : `NE PAS MODIFIER /root/.hermes/` — l'export est en lecture seule.
