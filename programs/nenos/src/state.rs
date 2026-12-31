use anchor_lang::prelude::*;

pub const MAX_DEPTH: usize = 8;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    pub signer: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Org {
    pub org_id: u64,
    pub owner: Pubkey,
    pub pending_owner: Pubkey,
    pub next_seat: u32,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Seat {
    pub org: Pubkey,
    pub seat_id: u32,
    /// Meaningless on seat 0, which has no parent.
    pub parent: u32,
    /// Zero means empty.
    pub holder: Pubkey,
    pub holder_seq: u16,
    pub limit: u64,
    pub spent: u64,
    /// Month `spent` belongs to. An older month means nothing is spent yet.
    pub month: u16,
    pub sign_max: u64,
    pub can_manage: bool,
    pub active: bool,
    pub bump: u8,
    /// From this second on the holder counts as gone. Zero means no end. The seats below go on.
    pub until: i64,
}

#[account]
#[derive(InitSpace)]
pub struct Load {
    pub org: Pubkey,
    pub pay_address: Pubkey,
    pub seat_id: u32,
    pub holder_seq: u16,
    pub amount_left: u64,
    pub month: u16,
    pub path: [u32; MAX_DEPTH],
    pub path_len: u8,
    pub created_at: i64,
    pub bump: u8,
}

impl Seat {
    pub fn place(&mut self, holder: Pubkey, until: i64) -> Result<()> {
        self.holder = holder;
        self.set_until(until)?;
        if holder != Pubkey::default() {
            self.holder_seq = self.holder_seq.checked_add(1).ok_or(NenosError::Overflow)?;
        }
        Ok(())
    }

    /// Only for someone whose time is not over: after that they have to be placed again, as a new person.
    pub fn set_until(&mut self, until: i64) -> Result<()> {
        require!(
            until == 0 || (self.holder != Pubkey::default() && until > Clock::get()?.unix_timestamp),
            NenosError::BadEnd
        );
        self.until = until;
        Ok(())
    }

    pub fn require_in_time(&self) -> Result<()> {
        require!(
            self.until == 0 || Clock::get()?.unix_timestamp < self.until,
            NenosError::TimeOver
        );
        Ok(())
    }

    pub fn charge(&mut self, amount: u64, month: u16) -> Result<()> {
        if self.month != month {
            self.spent = 0;
            self.month = month;
        }
        let spent = self.spent.checked_add(amount).ok_or(NenosError::Overflow)?;
        require!(spent <= self.limit, NenosError::OverLimit);
        self.spent = spent;
        Ok(())
    }
}

#[error_code]
pub enum NenosError {
    #[msg("Signer is not allowed to do this")]
    NotAllowed,
    #[msg("Seat path is broken: it must run from the seat up to seat 0")]
    BadPath,
    #[msg("Seat path is longer than 8 levels")]
    TooDeep,
    #[msg("A seat on the path is closed")]
    SeatClosed,
    #[msg("The parent seat cannot manage others")]
    ParentCannotManage,
    #[msg("A seat cannot move below itself")]
    Loop,
    #[msg("Amount must be above zero")]
    ZeroAmount,
    #[msg("Amount is over a monthly limit on the path")]
    OverLimit,
    #[msg("Amount is over a signing limit on the path")]
    OverSignMax,
    #[msg("The seat is empty or its holder has changed")]
    HolderChanged,
    #[msg("The payment address cannot be the vault")]
    PaysVault,
    #[msg("Load must be a top-level instruction and the only load in the transaction")]
    LoadNotAlone,
    #[msg("Amount is more than what is left on this load")]
    OverReturn,
    #[msg("A load record stays open for 48 hours")]
    TooEarly,
    #[msg("Number overflow")]
    Overflow,
    #[msg("The time of the person in this seat is over")]
    TimeOver,
    #[msg("The end must be in the future, and somebody must be in the seat")]
    BadEnd,
}
