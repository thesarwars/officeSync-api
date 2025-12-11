/**
 * ResponseDTO utility class
 * Maps database entities to DTO classes dynamically
 * Only includes fields defined in the DTO, automatically excluding fields like tenantId
 */
export class ResponseDTO {
  /**
   * Map entity/entities to the given DTO type.
   * @param dtoClass The DTO class (constructor function).
   * @param data Single entity object or array of entities.
   * @returns Mapped DTO instance(s) containing only fields defined in the DTO class
   *
   * @example
   * // Single entity
   * const project = ResponseDTO.map(ProjectResponseDto, projectEntity);
   *
   * @example
   * // Array of entities
   * const projects = ResponseDTO.map(ProjectResponseDto, projectEntities);
   */
  static map<T extends object>(dtoClass: new () => T, data: any | any[]): T | T[] {
    if (!data) {
      return data;
    }

    if (Array.isArray(data)) {
      return data.map((item) => this.mapSingle(dtoClass, item));
    }

    return this.mapSingle(dtoClass, data);
  }

  private static mapSingle<T extends object>(dtoClass: new () => T, entity: any): T {
    if (!entity) {
      return entity;
    }

    const dtoKeys = this.dtoKeys(dtoClass);

    if (dtoKeys.length > 0) {
      const mapped: any = {};

      dtoKeys.forEach((key) => {
        if (entity.hasOwnProperty(key)) {
          mapped[key] = entity[key];
        }
      });

      return mapped as T;
    }

    // Fallback: exclude tenantId only
    return this.excludeFields(entity, ['tenantId']) as T;
  }

  /**
   * Get all property keys from a DTO class
   */
  private static dtoKeys<T extends object>(dtoClass: new () => T): string[] {
    const dtoInstance = new dtoClass();
    return Object.keys(dtoInstance);
  }

  /**
   * Exclude specific fields from entity
   */
  private static excludeFields(entity: any, fieldsToExclude: string[]): any {
    const result: any = {};
    for (const key in entity) {
      if (entity.hasOwnProperty(key) && !fieldsToExclude.includes(key)) {
        result[key] = entity[key];
      }
    }
    return result;
  }
}
