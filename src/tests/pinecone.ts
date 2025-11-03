import { queryMemories } from '@/lib/pinecone/operations';

const query = 'who is Zbababa known as';
const memories = await queryMemories(query, {
  ignoreRecent: false,
});

console.log(memories);
