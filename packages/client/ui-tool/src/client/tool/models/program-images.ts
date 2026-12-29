/** The images a program call's nested calls produced, for the preview on its closed row. @module */
import type { MessageImageSource } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { imageCardModel } from './image-card-model.ts'
import type { ToolCallBlock } from './tool-call-model.ts'
import { webCardModel, webPreviewImages } from './web-card-model.ts'

/**
 * Collect the images that calls nested in a program call read or found: those `read_image` returned and those
 * the results of `web_search` name.
 * @param block - program Tool block, in any stage.
 * @returns the images in call order, including those of programs nested in it.
 */
export function programImages(block: ToolCallBlock): MessageImageSource[] {
  return block.subCalls.flatMap(subCall => [
    ...imageCardModel(subCall)?.images ?? [], ...webPreviewImages(webCardModel(subCall)), ...programImages(subCall),
  ])
}
