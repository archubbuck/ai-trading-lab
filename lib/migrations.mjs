import {migrate} from '@accelerate/data/migrations/postgres';
import {timeSeriesSchema} from '@accelerate/data/time-series/postgres';
import {provenanceSchema} from '@accelerate/data/provenance/postgres';
import {quotaMigration} from '@accelerate/http/rate-limit/postgres';
export const manifest=[
  {id:'lab-time-series/1',statements:timeSeriesSchema},
  {id:'lab-provenance/1',statements:provenanceSchema},
  quotaMigration,
  {id:'lab-datasets/1',requires:['lab-provenance/1','lab-time-series/1'],statements:[
    'CREATE TABLE IF NOT EXISTS lab_datasets (id text PRIMARY KEY, query_key text NOT NULL, retrieved_at timestamptz NOT NULL, payload jsonb NOT NULL)',
    'CREATE INDEX IF NOT EXISTS lab_datasets_query ON lab_datasets(query_key,retrieved_at DESC)'
  ]}
];
export const migrateLab=(db,options)=>migrate(db,manifest,options);
