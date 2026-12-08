import type { Feature, FeatureCollection } from 'geojson';
import { apiClient } from './client';
import type { Surface } from './surveyTools';
import { ApiError } from '../types/api';

export interface BuildingModel {
  available: boolean;
  name: string;
  architecture: string;
  training_data: string;
  reference_url: string;
  nominal_resolution_m: number;
  max_pixels: number;
}

export interface BuildingOptions {
  threshold: number;
  min_area_m2: number;
}

export interface BuildingProperties {
  building_id: string;
  area_m2: number;
  score: number;
}

export type BuildingFeature = Feature<Surface, BuildingProperties> & { id: string };

export interface BuildingResult extends FeatureCollection<Surface, BuildingProperties> {
  features: BuildingFeature[];
  image_id: string;
  analysis_id: string;
  review_revision: number;
  excluded_ids: string[];
  model: string;
  threshold: number;
  min_area_m2: number;
  candidate_count: number;
  total_area_m2: number;
  elapsed_ms: number;
}

export interface BuildingSummary {
  image_id: string;
  filename: string;
  model: string;
  analysis_id: string;
  candidate_count: number;
  retained_count: number;
  retained_area_m2: number;
  threshold: number;
  min_area_m2: number;
}

const imagePath = (imageId: string) => `/images/${encodeURIComponent(imageId)}/buildings`;

export const buildingsApi = {
  async model() {
    return (await apiClient.get<BuildingModel>('/buildings/model')).data;
  },
  async saved(imageId: string) {
    try {
      return (await apiClient.get<BuildingResult>(imagePath(imageId))).data;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
  async extract(imageId: string, options: BuildingOptions) {
    return (await apiClient.post<BuildingResult>(imagePath(imageId), options, {
      timeout: 180_000,
    })).data;
  },
  async saveSelection(result: BuildingResult, excluded: Set<string>) {
    return (await apiClient.put<BuildingResult>(imagePath(result.image_id) + '/selection', {
      analysis_id: result.analysis_id, review_revision: result.review_revision, excluded_ids: [...excluded].sort(),
    })).data;
  },
  async stats(taskId: string) {
    return (await apiClient.get<{ items: BuildingSummary[] }>(`/tasks/${encodeURIComponent(taskId)}/building-stats`)).data;
  },
};
