import { Injectable, Inject, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { eq, and, isNull } from 'drizzle-orm';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import { Logger } from 'nestjs-pino';
import { projects, projectEmails, Project, ProjectEmail } from './schema/project.schema';
import { projectStatuses } from '../settings/schema/settings.schema';
import { ProjectPriority, CreateProjectDto, UpdateProjectDto, LinkEmailDto, ProjectResponseDto } from './dto/project.dto';
import { taskSequences } from '../task/schema/task.schema';
import { ResponseDTO } from '../../common/utils/response-dto.util';

/**
 * Project Service
 * Handles all project-related business logic with tenant isolation
 */
@Injectable()
export class ProjectService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Create a new project with smart defaults
   * - Auto-generates identifier from name if not provided
   * - Sets default status if not provided
   * - Sets default priority to MEDIUM if not provided
   * - Links email conversation if conversationId provided
   */
  async create(tenantId: string, userId: string, createDto: CreateProjectDto): Promise<ProjectResponseDto> {
    this.logger.log(`Creating project for tenant: ${tenantId}`);

    // Generate identifier if not provided
    const identifier = createDto.identifier
      ? await this.ensureUniqueIdentifier(tenantId, createDto.identifier)
      : await this.generateIdentifierFromName(tenantId, createDto.name);

    // Get default status if not provided
    let statusId = createDto.statusId || undefined;
    if (!statusId) {
      const defaultStatusId = await this.getDefaultProjectStatusId(tenantId);
      statusId = defaultStatusId || undefined;
    }

    // Set default priority if not provided
    const priority = createDto.priority || ProjectPriority.MEDIUM;

    // Create project
    const [project] = await this.db
      .insert(projects)
      .values({
        tenantId,
        identifier,
        name: createDto.name,
        teamId: createDto.teamId,
        statusId,
        icon: createDto.icon,
        shortSummary: createDto.shortSummary,
        leadId: createDto.leadId,
        assignees: createDto.assignees || [],
        priority,
        budget: createDto.budget,
        description: createDto.description,
        startDate: createDto.startDate,
        endDate: createDto.endDate,
        createdBy: userId,
      })
      .returning();

    if (!project) {
      throw new BadRequestException('Failed to create project');
    }

    // Initialize task sequence for this project
    await this.db.insert(taskSequences).values({
      projectId: project.id,
      nextTaskNumber: 1,
    });

    // Link email conversation if provided
    if (createDto.conversationId) {
      await this.linkEmail(tenantId, project.id, userId, {
        conversationId: createDto.conversationId,
        subjectSnapshot: createDto.subjectSnapshot,
      });
    }

    this.logger.log(`Project created successfully: ${project.id} with identifier: ${identifier}`);
    return ResponseDTO.map(ProjectResponseDto, project) as ProjectResponseDto;
  }

  /**
   * Find all projects for a tenant (non-deleted)
   */
  async findAll(tenantId: string): Promise<ProjectResponseDto[]> {
    this.logger.log(`Finding all projects for tenant: ${tenantId}`);

    const allProjects = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.tenantId, tenantId), isNull(projects.deletedAt)));
    
    return ResponseDTO.map(ProjectResponseDto, allProjects) as ProjectResponseDto[];
  }

  /**
   * Find a single project by ID
   */
  async findOne(tenantId: string, projectId: string): Promise<ProjectResponseDto> {
    this.logger.log(`Finding project: ${projectId} for tenant: ${tenantId}`);

    const [project] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))
      .limit(1);

    if (!project) {
      throw new NotFoundException(`Project not found`);
    }

    return ResponseDTO.map(ProjectResponseDto, project) as ProjectResponseDto;
  }

  /**
   * Update a project
   */
  async update(tenantId: string, projectId: string, updateDto: UpdateProjectDto): Promise<ProjectResponseDto> {
    this.logger.log(`Updating project: ${projectId} for tenant: ${tenantId}`);

    // Verify project exists
    await this.findOne(tenantId, projectId);

    // If identifier is being changed, check uniqueness
    if (updateDto.identifier) {
      const existing = await this.db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.tenantId, tenantId),
            eq(projects.identifier, updateDto.identifier),
            isNull(projects.deletedAt),
          ),
        )
        .limit(1);

      if (existing.length > 0 && existing[0].id !== projectId) {
        throw new ConflictException(`Project identifier "${updateDto.identifier}" already exists`);
      }
    }

    const [updatedProject] = await this.db
      .update(projects)
      .set({
        ...updateDto,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();

    if (!updatedProject) {
      throw new BadRequestException('Failed to update project');
    }

    this.logger.log(`Project updated successfully: ${projectId}`);
    return ResponseDTO.map(ProjectResponseDto, updatedProject) as ProjectResponseDto;
  }

  /**
   * Soft delete a project
   */
  async remove(tenantId: string, projectId: string): Promise<void> {
    this.logger.log(`Soft deleting project: ${projectId} for tenant: ${tenantId}`);

    // Verify project exists
    await this.findOne(tenantId, projectId);

    await this.db
      .update(projects)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId));

    this.logger.log(`Project soft deleted successfully: ${projectId}`);
  }

  /**
   * Generate project identifier from name
   * Extracts first letter of each word (min 2 chars)
   * Example: "Misc. Tasks" → "MT"
   * Ensures uniqueness by appending number if needed (MT, MT2, MT3, etc.)
   */
  private async generateIdentifierFromName(tenantId: string, name: string): Promise<string> {
    // Extract words and get first letter of each
    const words = name
      .split(/\s+/)
      .map((word) => word.replace(/[^a-zA-Z]/g, '')) // Remove non-letter chars
      .filter((word) => word.length > 0);

    let baseIdentifier = '';
    if (words.length === 0) {
      baseIdentifier = 'PROJ';
    } else if (words.length === 1) {
      // Single word: take first 2 letters
      baseIdentifier = words[0].substring(0, 2).toUpperCase();
    } else {
      // Multiple words: take first letter of each word
      baseIdentifier = words
        .map((word) => word[0])
        .join('')
        .toUpperCase();
    }

    // Ensure minimum 2 characters
    if (baseIdentifier.length < 2) {
      baseIdentifier = baseIdentifier.padEnd(2, 'X');
    }

    return this.ensureUniqueIdentifier(tenantId, baseIdentifier);
  }

  /**
   * Ensure identifier is unique within tenant
   * Appends number if needed (ID, ID2, ID3, etc.)
   */
  private async ensureUniqueIdentifier(tenantId: string, baseIdentifier: string): Promise<string> {
    let identifier = baseIdentifier;
    let suffix = 1;

    while (true) {
      const existing = await this.db
        .select()
        .from(projects)
        .where(
          and(eq(projects.tenantId, tenantId), eq(projects.identifier, identifier), isNull(projects.deletedAt)),
        )
        .limit(1);

      if (existing.length === 0) {
        return identifier;
      }

      suffix++;
      identifier = `${baseIdentifier}${suffix}`;
    }
  }

  /**
   * Get default project status ID for tenant
   * Returns first project status (by order) or null if none exist
   */
  private async getDefaultProjectStatusId(tenantId: string): Promise<string | null> {
    const [defaultStatus] = await this.db
      .select()
      .from(projectStatuses)
      .where(and(eq(projectStatuses.tenantId, tenantId), isNull(projectStatuses.deletedAt)))
      .orderBy(projectStatuses.order)
      .limit(1);

    return defaultStatus?.id || null;
  }

  /**
   * Link an email conversation to a project
   */
  async linkEmail(tenantId: string, projectId: string, userId: string, linkDto: LinkEmailDto): Promise<ProjectEmail> {
    this.logger.log(`Linking email ${linkDto.conversationId} to project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.findOne(tenantId, projectId);

    // Check if email is already linked
    const existing = await this.db
      .select()
      .from(projectEmails)
      .where(
        and(
          eq(projectEmails.projectId, projectId),
          eq(projectEmails.conversationId, linkDto.conversationId),
          isNull(projectEmails.deletedAt),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException('Email conversation is already linked to this project');
    }

    const [linkedEmail] = await this.db
      .insert(projectEmails)
      .values({
        projectId,
        conversationId: linkDto.conversationId,
        subjectSnapshot: linkDto.subjectSnapshot,
        linkedBy: userId,
      })
      .returning();

    if (!linkedEmail) {
      throw new BadRequestException('Failed to link email');
    }

    this.logger.log(`Email linked successfully to project: ${projectId}`);
    return linkedEmail;
  }

  /**
   * Get all linked emails for a project
   */
  async getLinkedEmails(tenantId: string, projectId: string): Promise<ProjectEmail[]> {
    this.logger.log(`Getting linked emails for project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.findOne(tenantId, projectId);

    return this.db
      .select()
      .from(projectEmails)
      .where(and(eq(projectEmails.projectId, projectId), isNull(projectEmails.deletedAt)));
  }

  /**
   * Unlink an email conversation from a project
   */
  async unlinkEmail(tenantId: string, projectId: string, conversationId: string): Promise<void> {
    this.logger.log(`Unlinking email ${conversationId} from project: ${projectId}`);

    // Verify project exists and belongs to tenant
    await this.findOne(tenantId, projectId);

    const [emailLink] = await this.db
      .select()
      .from(projectEmails)
      .where(
        and(
          eq(projectEmails.projectId, projectId),
          eq(projectEmails.conversationId, conversationId),
          isNull(projectEmails.deletedAt),
        ),
      )
      .limit(1);

    if (!emailLink) {
      throw new NotFoundException('Email link not found');
    }

    await this.db
      .update(projectEmails)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projectEmails.id, emailLink.id));

    this.logger.log(`Email unlinked successfully from project: ${projectId}`);
  }
}
