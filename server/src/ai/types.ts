export interface Source {
  /** 1-based number the model uses to cite this passage, e.g. [2]. */
  n: number;
  documentTitle: string;
  page: number | null;
  text: string;
}

export interface ModelAnswer {
  status: "answered" | "not_found";
  answer: string;
  citations: { source: number; quote: string }[];
}

export interface Turn {
  question: string;
  answer: string;
}

export interface AiProvider {
  /** Embeddings for document chunks, same order as input, unit length. */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embedding for a search query, unit length. */
  embedQuery(text: string): Promise<number[]>;
  /** Answers a question from the given passages only. */
  answer(input: { question: string; history: Turn[]; sources: Source[] }): Promise<ModelAnswer>;
}
