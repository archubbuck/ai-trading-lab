import {migrate} from '@accelerate/data/migrations/postgres';
import {timeSeriesSchema} from '@accelerate/data/time-series/postgres';
import {provenanceSchema} from '@accelerate/data/provenance/postgres';
import {quotaMigration} from '@accelerate/http/rate-limit/postgres';
import {workflowMigration} from '@accelerate/messaging/workflows/postgres';
export const manifest=[
  workflowMigration,
  {id:'lab-time-series/1',statements:timeSeriesSchema},
  {id:'lab-provenance/1',statements:provenanceSchema},
  quotaMigration,
  {id:'lab-datasets/1',requires:['lab-provenance/1','lab-time-series/1'],statements:[
    'CREATE TABLE IF NOT EXISTS lab_datasets (id text PRIMARY KEY, query_key text NOT NULL, retrieved_at timestamptz NOT NULL, payload jsonb NOT NULL)',
    'CREATE INDEX IF NOT EXISTS lab_datasets_query ON lab_datasets(query_key,retrieved_at DESC)'
  ]},
  {id:'lab-backtest-batches/1',requires:['lab-datasets/1'],statements:[
    'CREATE TABLE IF NOT EXISTS lab_backtest_batches (id text PRIMARY KEY, payload jsonb NOT NULL, created_at timestamptz NOT NULL)',
    'CREATE INDEX IF NOT EXISTS lab_backtest_batches_created ON lab_backtest_batches(created_at DESC,id DESC)'
  ]}
];
export const migrateLab=(db,options)=>migrate(db,manifest,options);
