import { randomUUID } from 'crypto'
import config from '../../config'
import { putItem, queryItems } from './dynamoClient'
import type { DeyeStats, DeyeToken } from '../../integrations/deye'

// A slow DynamoDB call must not keep /solar from sending its report.
const DYNAMO_TIMEOUT_MS = 2_000
const callOptions = () => ({
  abortSignal: AbortSignal.timeout(DYNAMO_TIMEOUT_MS),
})

const statsKey = (deviceSn: string): string => `deyeStats#${deviceSn}`
const tokenKey = (scope: string): string => `deyeToken#${scope}`
// The token row is overwritten in place, so only one credential per scope is
// ever stored (older tokens stay valid at Deye for ~60 days).
const TOKEN_SORT_KEY = 'current'

export type DeyeStatsRecord = {
  type: string
  timestamp: string
  deviceSn: string
  payload: DeyeStats
}

export async function saveDeyeStats(
  stats: DeyeStats,
  deviceSn: string,
): Promise<void> {
  await putItem(
    config.DEVICE_STATS_TABLE_NAME,
    {
      id: randomUUID(),
      type: statsKey(deviceSn),
      timestamp: new Date().toISOString(),
      deviceSn,
      payload: stats,
    },
    callOptions(),
  )
}

async function latestByType<T>(type: string): Promise<T | null> {
  const items = await queryItems<T>(
    {
      TableName: config.DEVICE_STATS_TABLE_NAME,
      KeyConditionExpression: '#type = :type',
      ExpressionAttributeNames: { '#type': 'type' },
      ExpressionAttributeValues: { ':type': type },
      ScanIndexForward: false,
      ConsistentRead: true,
      Limit: 1,
    },
    callOptions(),
  )
  return items[0] ?? null
}

export function fetchLatestDeyeStats(
  deviceSn: string,
): Promise<DeyeStatsRecord | null> {
  return latestByType<DeyeStatsRecord>(statsKey(deviceSn))
}

type DeyeTokenRecord = { payload: DeyeToken }

export async function saveDeyeToken(
  token: DeyeToken,
  scope: string,
): Promise<void> {
  await putItem(
    config.DEVICE_STATS_TABLE_NAME,
    {
      type: tokenKey(scope),
      timestamp: TOKEN_SORT_KEY,
      payload: token,
    },
    callOptions(),
  )
}

export async function fetchLatestDeyeToken(
  scope: string,
): Promise<DeyeToken | null> {
  const record = await latestByType<DeyeTokenRecord>(tokenKey(scope))
  return record?.payload ?? null
}
